#!/usr/bin/env node
// Verification Suite for Slot Topology Alignment Planner (Cases 1 / 2 / 3),
// Kinematic Safety Locks (Core-Anatomy Lock, Sole-Lower-Body Lock, Switch-Group Cascade, Under-Layer Seam Closure),
// VLM `slot-topology-alignment` Host Protocol, and Zero-Drift Prompt Previews.

import assert from 'node:assert/strict';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { freePlacement } from '../src/modules/reskin/core/freePart.ts';
import { prepareReskin } from '../src/modules/reskin/core/pipeline.ts';
import { buildTemplateRigProfile } from '../src/modules/reskin/core/rigProfiler.ts';
import {
  applySlotAlignmentPlacements,
  describeTemplateAlignmentSlots,
  sanitizeAndEnforceSlotAlignment,
  slotAlignmentSheetNote,
} from '../src/modules/reskin/core/slotAlignment.ts';
import { buildSlotLabels, LABEL_BAND_PX } from '../src/modules/reskin/core/slotLabels.ts';
import {
  buildRepaintPromptPreviews,
  buildSheetsStepPromptPreviews,
} from '../src/modules/reskin/promptPreview.ts';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import { createVlmAnalysisHost } from './host-modules/vlmAnalysisHost.mjs';
import { loadDistTemplate, runTests } from './reskin-test-lib.mjs';

await runTests({
  case1ExactOneToOneMatchProducesCleanBaseline() {
    const loaded = loadDistTemplate('217双刀兵');
    const doc = readSkel(loaded.readBytes(loaded.runtime.skeletonPath));
    const slots = describeTemplateAlignmentSlots({ template: loaded.template, doc });
    const plan = sanitizeAndEnforceSlotAlignment(null, slots, { poseIndex: 1 });
    assert.equal(plan.verdict, '1to1');
    assert.deepEqual(plan.omittedRegions, []);
    assert.deepEqual(plan.absorptions, []);
    assert.match(plan.summary, /1:1/u);
  },

  case2SkinHasMorePartsExpandsHostDirectionallyAndEmitsPositiveAndNegativePrompts() {
    const loaded = loadDistTemplate('217双刀兵');
    const doc = readSkel(loaded.readBytes(loaded.runtime.skeletonPath));
    const parts = classifyParts(loaded.template);
    const labels = buildSlotLabels(loaded.template, parts);
    const slots = describeTemplateAlignmentSlots({ template: loaded.template, doc, labels });

    // Host `zuodabi` (`L UP-ARM`) absorbs an extra left shoulder beast pauldron, while VLM also mistakenly puts `zuodabi` in `omittedRegions`.
    const plan = sanitizeAndEnforceSlotAlignment(
      {
        source: 'vlm',
        omittedRegions: ['zuodabi'],
        absorptions: [
          {
            feature: '左肩兽首肩甲',
            hostRegion: 'zuodabi',
            expandTier: 'generous',
            directions: ['top', 'left'],
            excludeRegions: ['xiashen'],
          },
        ],
      },
      slots,
      { poseIndex: 1, modelLabel: 'GPT-6.3' },
    );
    assert.equal(plan.verdict, 'skin_has_more');
    assert.ok(!plan.omittedRegions.includes('zuodabi'), 'host region protected from omission');
    assert.equal(plan.absorptions.length, 1);

    const originals = loaded.loadOriginals();
    const origArm = originals.get('zuodabi');
    assert.ok(origArm);
    const baseBox = freePlacement(origArm);
    const baseMap = new Map([['zuodabi', baseBox]]);
    const expanded = applySlotAlignmentPlacements(baseMap, originals, plan).get('zuodabi');
    assert.ok(expanded);
    assert.ok(expanded.offsetX < baseBox.offsetX, 'expanded further left');
    assert.ok(expanded.offsetY < baseBox.offsetY, 'expanded further top');
    const origRightPad = baseBox.offsetX + baseBox.width - origArm.width;
    const newRightPad = expanded.offsetX + expanded.width - origArm.width;
    assert.equal(newRightPad, origRightPad, 'non-targeted right side stays compact');

    // Verify prompt note & `buildSheetsStepPromptPreviews` / `buildRepaintPromptPreviews` include the merge + exclusion directives.
    const prepared = prepareReskin({
      template: loaded.template,
      pagePma: loaded.loadPagePma(),
      originals,
      partMode: 'free',
      heads: true,
      freeParts: applySlotAlignmentPlacements(
        new Map(parts.filter((p) => p.lane === 'character').map((p) => [p.regionName, freePlacement(p.region)])),
        new Map(parts.map((p) => [p.regionName, { width: p.region.originalWidth, height: p.region.originalHeight }])),
        plan,
      ),
      labels,
    });
    const note = slotAlignmentSheetNote(prepared.sheets[0], plan, labels);
    assert.match(note, /左肩兽首肩甲/u);
    assert.match(note, /L UP-ARM（左大臂）/u);
    assert.match(note, /向上\/左扩展区延伸/u);
    assert.match(note, /严禁在 TORSO（躯干）槽位重复画出/u);

    const fakeRecord = {
      runId: 'run-align-test',
      createdAt: new Date().toISOString(),
      templateId: loaded.template.templateId,
      templateVersion: loaded.template.version,
      userPrompt: '银甲女将',
      status: 'waiting',
      checkpoint: 'sheets',
      partMode: 'free',
      pose: 1,
      slotAlignment: plan,
      requests: [
        { kind: 'design', group: 0, plan: { sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: '#808080', slots: [], detailLossWarning: false }, note: '', operationId: 'op-d', finalPrompt: 'd', status: 'received', errorCode: null, suspects: [], aspectMismatch: false },
        { kind: 'pose', group: 0, design: 0, plan: { sheetIndex: 0, width: 1024, height: 1024, scale: 1, backgroundColor: '#808080', slots: [], detailLossWarning: false }, note: '', operationId: 'op-p', finalPrompt: 'p', status: 'received', errorCode: null, suspects: [], aspectMismatch: false },
        ...prepared.sheets.map((sp) => ({
          kind: 'sheet',
          group: 0,
          partMode: 'free',
          heads: true,
          plan: sp,
          note: '',
          operationId: null,
          finalPrompt: null,
          status: 'pending',
          errorCode: null,
          suspects: [],
          aspectMismatch: false,
        })),
      ],
      picks: {},
      lastRepaint: null,
      sheetCount: prepared.sheets.length,
      warnings: [],
      suspectRegions: [],
      errorCode: null,
      fake: true,
      remoteModelId: null,
    };
    const previews = buildSheetsStepPromptPreviews({ record: fakeRecord, template: loaded.template });
    assert.equal(previews.length, prepared.sheets.length);
    assert.match(previews[0].finalPrompt, /左肩兽首肩甲/u);
    assert.ok(previews[0].finalPrompt.length < 4000, 'sheet prompt stays well within model limit');

    const repaintPreviews = buildRepaintPromptPreviews({
      record: fakeRecord,
      template: loaded.template,
      selectedRegions: ['zuodabi', 'xiashen'],
      partMode: 'free',
      note: '',
      hasPartReference: false,
      templateSizes: [{ regionName: 'zuodabi', width: 80, height: 80 }, { regionName: 'xiashen', width: 120, height: 140 }],
      freeSizes: [{ regionName: 'zuodabi', width: expanded.width, height: expanded.height }, { regionName: 'xiashen', width: 150, height: 170 }],
      slotLabels: Object.fromEntries(labels),
    });
    assert.equal(repaintPreviews.length, 1);
    assert.match(repaintPreviews[0].finalPrompt, /左肩兽首肩甲/u);
  },

  case3SkinHasFewerPartsEnforcesCoreLockSoleLowerBodyLockSwitchGroupCascadeAndManualReversal() {
    // 1. Core-Anatomy Lock + Under-Layer Seam Closure on `217双刀兵`
    const shuangdao = loadDistTemplate('217双刀兵');
    const sdDoc = readSkel(shuangdao.readBytes(shuangdao.runtime.skeletonPath));
    const sdParts = classifyParts(shuangdao.template);
    const sdLabels = buildSlotLabels(shuangdao.template, sdParts);
    const sdSlots = describeTemplateAlignmentSlots({ template: shuangdao.template, doc: sdDoc, labels: sdLabels });

    const sdPlan = sanitizeAndEnforceSlotAlignment(
      {
        source: 'vlm',
        // VLM tries to omit core head, torso, arm, hand, thigh, foot ALONGSIDE valid decorative shoulder pads & front hem!
        omittedRegions: ['head', 'xiashen', 'zuodabi', 'youshou', 'zuotui', 'jiao1', 'jianjia1', 'jianjia2', 'jianjia3', 'xiabai'],
        regionNotes: { zuoxiaobi: '短袖改为绘制裸露小臂与腕带' },
      },
      sdSlots,
      { poseIndex: 0 },
    );
    assert.equal(sdPlan.verdict, 'skin_has_fewer');
    // Core anatomy strictly rescued!
    for (const core of ['head', 'xiashen', 'zuodabi', 'youshou', 'zuotui', 'jiao1']) {
      assert.ok(!sdPlan.omittedRegions.includes(core), `core anatomy ${core} must NEVER be omitted`);
    }
    // Optional armor & front hem cleanly omitted!
    assert.deepEqual(sdPlan.omittedRegions, ['jianjia1', 'jianjia2', 'jianjia3', 'xiabai']);
    assert.equal(sdPlan.regionNotes?.zuoxiaobi, '短袖改为绘制裸露小臂与腕带');
    assert.match(sdPlan.regionNotes?.xiashen ?? '', /完整闭合/u, 'auto-injected under-layer seam closure note on TORSO');

    // Verify `prepareReskin` omits `sdPlan.omittedRegions` from generated sheets!
    const preparedSkipped = prepareReskin({
      template: shuangdao.template,
      pagePma: shuangdao.loadPagePma(),
      originals: shuangdao.loadOriginals(),
      partMode: 'free',
      heads: true,
      skipRegions: new Set(sdPlan.omittedRegions),
      labels: sdLabels,
      minShortSide: 32,
    });
    const drawnRegions = new Set(preparedSkipped.sheets.flatMap((s) => s.slots.map((sl) => sl.regionName)));
    for (const omitted of sdPlan.omittedRegions) {
      assert.ok(!drawnRegions.has(omitted), `omitted decorative slot ${omitted} excluded from AI generation sheets`);
    }
    assert.ok(drawnRegions.has('xiashen') && drawnRegions.has('head'), 'core slots remain on AI generation sheets');

    // 2. Manual Override Reversal (`userRegionOverrides`): user clicks `xiabai` back to `'keep'`!
    const userRestored = sanitizeAndEnforceSlotAlignment(
      {
        ...sdPlan,
        source: 'user-edited',
        userRegionOverrides: { xiabai: 'keep' },
      },
      sdSlots,
      { poseIndex: 0 },
    );
    assert.ok(!userRestored.omittedRegions.includes('xiabai'), 'user manual keep override restores xiabai');
    assert.ok(userRestored.omittedRegions.includes('jianjia1'), 'other omitted parts remain omitted');

    // 3. `205张让` core legs (`ydatui`/`zdatui`/`yxiaotui`/`zxiaotui`) are locked, while on a legless robed rig primary `SKIRT` locks automatically!
    const zhangrang = loadDistTemplate('205张让');
    const zrDoc = readSkel(zhangrang.readBytes(zhangrang.runtime.skeletonPath));
    const zrSlots = describeTemplateAlignmentSlots({ template: zhangrang.template, doc: zrDoc });
    for (const legPart of ['ydatui', 'zdatui', 'yxiaotui', 'zxiaotui']) {
      assert.equal(zrSlots.find((s) => s.regionName === legPart)?.canOmit, false, `205张让 core leg ${legPart} locked`);
    }
    const earringsOmittable = zrSlots.filter((s) => s.regionName === 'fa2' || s.regionName === 'fa21');
    assert.ok(earringsOmittable.every((s) => s.canOmit), '205张让 earrings fa2/fa21 are omittable');

    const leglessRobedTpl = structuredClone(zhangrang.template);
    leglessRobedTpl.runtimeSets[0].parts = leglessRobedTpl.runtimeSets[0].parts.filter(
      (p) => !['ydatui', 'zdatui', 'yxiaotui', 'zxiaotui'].includes(p.regionName),
    );
    const leglessSlots = describeTemplateAlignmentSlots({ template: leglessRobedTpl, doc: zrDoc });
    const lockedLower = leglessSlots.find((s) => !s.canOmit && /\b(?:SKIRT|PANTS)\b/u.test(s.label));
    assert.ok(lockedLower, 'legless robed rig automatically locks primary SKIRT slot against omission');

    // 4. `switchGroup` Cascade on multi-attachment switch slots (`6020貂蝉`).
    const diaochan = loadDistTemplate('6020貂蝉');
    const dcDoc = readSkel(diaochan.readBytes(diaochan.runtime.skeletonPath));
    const dcRig = buildTemplateRigProfile({ template: diaochan.template, doc: dcDoc });
    const dcWithRig = {
      ...diaochan.template,
      custom: {
        name: '貂蝉',
        code: '6020',
        kinds: Object.fromEntries(Object.entries(dcRig.partRoles).map(([k, v]) => [k, v.kind])),
        idleAnimation: dcRig.idleAnimation,
        faces: 'right',
        rigProfile: dcRig,
      },
    };
    const dcSlots = describeTemplateAlignmentSlots({ template: dcWithRig, doc: dcDoc, rigProfile: dcRig });
    const groupedDecorative = dcSlots.filter((s) => s.canOmit && s.primaryGroupRegion !== s.regionName);
    if (groupedDecorative.length > 0) {
      const sampleAlt = groupedDecorative[0];
      const cascaded = sanitizeAndEnforceSlotAlignment(
        { omittedRegions: [sampleAlt.primaryGroupRegion] },
        dcSlots,
      );
      assert.ok(
        cascaded.omittedRegions.includes(sampleAlt.regionName),
        `omitting primary ${sampleAlt.primaryGroupRegion} automatically cascades to switch-frame sibling ${sampleAlt.regionName}`,
      );
    }
  },

  async vlmHostSupportsSlotTopologyAlignmentTask() {
    const fakeSessions = {
      defaultProviderId: () => 'dmx-1',
      providerConfigs: () => [
        {
          providerId: 'dmx-1',
          profileId: 'dmxapi',
          name: 'DMXAPI',
          baseUrl: 'https://www.dmxapi.cn',
          enabled: true,
          configRevision: 1,
          models: [
            {
              localModelId: 'm-vlm',
              remoteModelId: 'gpt-6.3-astra',
              displayName: 'GPT-6.3 Astra',
              enabled: true,
              activeForTools: true,
              indexed: true,
              category: 'reasoning_multimodal',
              operationProfileId: 'openai.responses.v1',
              authStrategy: 'raw-authorization',
            },
          ],
        },
      ],
      credentialStatus: () => ({ configured: true }),
      readCredential: () => 'sk-fake-test-credential-only',
    };

    let seenPrompt = '';
    const host = createVlmAnalysisHost({
      sessions: fakeSessions,
      assertPublicProviderEndpoint: async () => {},
      fetchImpl: async (_url, init) => {
        const payload = JSON.parse(init.body);
        seenPrompt = payload.input[0].content[0].text;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            output_text: '```json\n{"summary":"新皮肤无肩甲且多了高领披肩","omittedRegions":["jianjia2","jianjia3"],"absorptions":[{"feature":"高领披肩","hostRegion":"xiashen","expandTier":"standard","directions":["top"],"excludeRegions":["zuodabi","youdabi"]}],"regionNotes":{}}\n```',
          }),
        };
      },
    });

    const shuangdao = loadDistTemplate('217双刀兵');
    const sdDoc = readSkel(shuangdao.readBytes(shuangdao.runtime.skeletonPath));
    const sdSlots = describeTemplateAlignmentSlots({ template: shuangdao.template, doc: sdDoc });

    const res = await host.analyze('s1', {
      task: 'slot-topology-alignment',
      images: [
        { label: 'target-skin-pose', pngBase64: 'AQIDBA==' },
        { label: 'template-idle-guide', pngBase64: 'AQIDBA==' },
      ],
      context: {
        attachedImages: ['target-skin-pose', 'template-idle-guide'],
        userPrompt: '刺客劲装，带高领披肩，无肩甲',
        hasWeaponReference: false,
        slots: sdSlots,
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.match(seenPrompt, /拓扑拆分对齐总监/u);

    const enforced = sanitizeAndEnforceSlotAlignment(res.body.data, sdSlots, {
      poseIndex: 1,
      defaultSource: 'vlm',
      modelLabel: res.body.modelLabel,
    });
    assert.equal(enforced.verdict, 'mixed');
    assert.deepEqual(enforced.omittedRegions, ['jianjia2', 'jianjia3']);
    assert.equal(enforced.absorptions[0].hostRegion, 'xiashen');
    assert.equal(enforced.absorptions[0].feature, '高领披肩');
  },
});
