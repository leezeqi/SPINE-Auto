#!/usr/bin/env node
// Verification Suite for Slot Topology Alignment Planner (Cases 1 / 2 / 3),
// Kinematic Safety Locks (Core-Anatomy Lock, Sole-Lower-Body Lock, Switch-Group Cascade, Under-Layer Seam Closure),
// VLM `slot-topology-alignment` Host Protocol, and Zero-Drift Prompt Previews.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { freePlacement } from '../src/modules/reskin/core/freePart.ts';
import { analyzeHandTopology } from '../src/modules/reskin/core/handTopology.ts';
import { createImage } from '../src/modules/reskin/core/image.ts';
import { buildRigPoseFrame } from '../src/modules/reskin/core/mannequinGuide.ts';
import { prepareReskin } from '../src/modules/reskin/core/pipeline.ts';
import {
  decomposePoseToTemplateParts,
  patchSingleSlotOnSheets,
  renderPureSilhouetteSheet,
  renderTransparentPartsSheet,
} from '../src/modules/reskin/core/poseDecompose.ts';
import { fakePoseImage } from '../src/modules/reskin/core/poseImage.ts';
import { buildTemplateRigProfile } from '../src/modules/reskin/core/rigProfiler.ts';
import { weaponSlots } from '../src/modules/reskin/core/weaponSkeleton.ts';
import {
  applySlotAlignmentPlacements,
  canTrimAlignmentSlot,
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
import { codeRoot, loadDistTemplate, runTests } from './reskin-test-lib.mjs';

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
    const note = prepared.sheets.map((sheet) => slotAlignmentSheetNote(sheet, plan, labels)).join('\n');
    assert.match(note, /左肩兽首肩甲/u);
    assert.match(note, /L UP-ARM（左大臂）/u);
    assert.match(note, /向上\/左扩展区延伸/u);
    assert.match(note, /TORSO（躯干）槽位严禁重复(?:画出|绘制)/u);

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
    const allPrompts = previews.map((p) => p.finalPrompt).join('\n');
    assert.match(allPrompts, /左肩兽首肩甲/u);
    assert.ok(previews.every((p) => p.finalPrompt.length < 4000), 'sheet prompt stays well within model limit');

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

  defaultWeaponNeverAutoOmittedWithoutReferenceAndHandRolesCompileCleanly() {
    const shuangdao = loadDistTemplate('217双刀兵');
    const sdDoc = readSkel(shuangdao.readBytes(shuangdao.runtime.skeletonPath));
    const sdSlots = describeTemplateAlignmentSlots({
      template: shuangdao.template,
      doc: sdDoc,
      hasWeaponReference: false,
    });
    const wpnDesc = sdSlots.find((s) => s.lane === 'weapon');
    assert.ok(wpnDesc, '217双刀兵 weapon slot descriptor exists');
    assert.equal(wpnDesc.canOmit, false, 'weapon slot can NEVER be auto-omitted when no weapon reference is given');

    // Even if VLM tries to omit the weapon slot (`wuqi`), sanitizeAndEnforceSlotAlignment rejects omitting it!
    const guarded = sanitizeAndEnforceSlotAlignment(
      { source: 'vlm', omittedRegions: [wpnDesc.regionName, 'zuoshou', 'youshou'] },
      sdSlots,
      { poseIndex: 1 },
    );
    assert.equal(guarded.omittedRegions.includes(wpnDesc.regionName), false, 'weapon blocked from omittedRegions');
    assert.equal(guarded.omittedRegions.includes('zuoshou'), false, 'left grip hand blocked from omittedRegions');
    assert.equal(guarded.omittedRegions.includes('youshou'), false, 'right grip hand blocked from omittedRegions');
    assert.equal(guarded.handRoles?.zuoshou?.role, 'single_grip');
    assert.equal(guarded.handRoles?.youshou?.role, 'single_grip');

    // Dual-layer grip prompt note on `6020貂蝉` (`zuoshou` palm behind fan, `zuozhi` front fingers over fan)
    const diaochan = loadDistTemplate('6020貂蝉');
    const dcDoc = readSkel(diaochan.readBytes(diaochan.runtime.skeletonPath));
    const dcTopo = analyzeHandTopology({ template: diaochan.template, doc: dcDoc });
    const dcLabels = buildSlotLabels(diaochan.template, classifyParts(diaochan.template), undefined, undefined, dcTopo);
    const dcSlots = describeTemplateAlignmentSlots({ template: diaochan.template, doc: dcDoc, labels: dcLabels });
    const dcPlan = sanitizeAndEnforceSlotAlignment(null, dcSlots, { poseIndex: 0 });
    assert.equal(dcPlan.handRoles?.zuoshou?.role, 'dual_grip_back');
    assert.equal(dcPlan.handRoles?.zuozhi?.role, 'dual_grip_front');
    assert.equal(dcPlan.handRoles?.youshou?.role, 'free_hand');
    const dcNote = slotAlignmentSheetNote(
      {
        sheetIndex: 0,
        width: 1024,
        height: 1536,
        scale: 1,
        backgroundColor: '#22cc44',
        detailLossWarning: false,
        slots: ['zuoshou', 'zuozhi', 'youshou'].map((rn, idx) => ({
          regionName: rn,
          x: idx * 100,
          y: 40,
          width: 80,
          height: 80,
          label: dcLabels.get(rn),
        })),
      },
      dcPlan,
      dcLabels,
    );
    assert.match(dcNote, /双层握持掌心后层/u);
    assert.match(dcNote, /双层握持前层手指/u);
    assert.match(dcNote, /非握持自由手/u);
    assert.match(dcNote, /人物左手/u);
    assert.match(dcNote, /人物右手/u);
  },

  shamokeCustomTemplateResolvesDeadAttachmentAndDualGripIfPresent() {
    const shamokeDir = path.resolve(codeRoot, '..', 'assets', 'templates', 'custom-4ad1a11c2fae');
    const currentFile = path.join(shamokeDir, 'current.json');
    if (!fs.existsSync(currentFile)) return;
    const tpl = JSON.parse(fs.readFileSync(currentFile, 'utf8'));
    const skelPath = path.join(shamokeDir, 'files', ...tpl.runtimeSets[0].skeletonPath.split('/'));
    const doc = readSkel(new Uint8Array(fs.readFileSync(skelPath)));
    const rigProfile = buildTemplateRigProfile({ template: tpl, doc });
    const upgraded = {
      ...tpl,
      custom: {
        ...tpl.custom,
        kinds: Object.fromEntries(Object.entries(rigProfile.partRoles).map(([k, v]) => [k, v.kind])),
        labels: undefined,
        rigProfile,
      },
    };
    const handTopo = analyzeHandTopology({ template: upgraded, doc, rigProfile });
    const labels = buildSlotLabels(upgraded, classifyParts(upgraded), undefined, undefined, handTopo);
    const descriptors = describeTemplateAlignmentSlots({
      template: upgraded,
      doc,
      rigProfile,
      labels,
      hasWeaponReference: false,
    });
    const byRn = new Map(descriptors.map((d) => [d.regionName, d]));
    assert.equal(byRn.get('youshou_z')?.label, 'R HAND');
    assert.equal(byRn.get('youshou_z')?.handGripRole, 'free_hand');
    assert.equal(byRn.get('youshou_z')?.screenSide, 'left');
    assert.equal(byRn.get('zuoshou_z')?.label, 'L HAND');
    assert.equal(byRn.get('zuoshou_z')?.handGripRole, 'dual_grip_back');
    assert.equal(byRn.get('zuoshou_z')?.screenSide, 'right');
    assert.equal(byRn.get('sho')?.label, 'L FINGERS');
    assert.equal(byRn.get('sho')?.handGripRole, 'dual_grip_front');
    assert.equal(byRn.get('sho')?.screenSide, 'right');
    assert.equal(byRn.get('wuqi')?.canOmit, false);
  },

  case4OversizedTemplatePartTrimsSanitizeProtectJointsAndShrinkDecomposedSilhouette() {
    const shuangdao = loadDistTemplate('217双刀兵');
    const sdDoc = readSkel(shuangdao.readBytes(shuangdao.runtime.skeletonPath));
    const sdParts = classifyParts(shuangdao.template);
    const sdLabels = buildSlotLabels(shuangdao.template, sdParts);
    const sdSlots = describeTemplateAlignmentSlots({ template: shuangdao.template, doc: sdDoc, labels: sdLabels });

    // 1. `sanitizeAndEnforceSlotAlignment` validates `trims`, clamps ratios, drops opposite edges,
    //    and blocks forbidden/omitted slots (HEAD / HAND / FOOT / WEAPON).
    const plan = sanitizeAndEnforceSlotAlignment(
      {
        source: 'vlm',
        omittedRegions: ['jianjia2'],
        absorptions: [{ feature: '护臂菱晶', hostRegion: 'zuoxiaobi', expandTier: 'compact', directions: ['right'] }],
        trims: [
          { regionName: 'zuoxiaobi', trimEdges: ['bottom', 'top', 'right'], trimRatio: 0.92, reason: '模板大广袖远长于新皮肤短袖与护臂' },
          { regionName: 'head', trimEdges: ['bottom'], trimRatio: 0.5, reason: '非法裁头' },
          { regionName: 'youshou', trimEdges: ['bottom'], trimRatio: 0.4, reason: '非法裁手' },
          { regionName: 'jiao1', trimEdges: ['bottom'], trimRatio: 0.4, reason: '非法裁脚' },
          { regionName: 'jianjia2', trimEdges: ['bottom'], trimRatio: 0.5, reason: '已省略槽位' },
        ],
        regionNotes: {
          zuoxiaobi: '改短广袖',
          xiashen: '胸甲绘制完整',
        },
      },
      sdSlots,
      { poseIndex: 1 },
    );

    assert.equal(plan.trims?.length, 1);
    assert.deepEqual(plan.trims?.[0], {
      regionName: 'zuoxiaobi',
      trimEdges: ['bottom', 'right'],
      trimRatio: 0.82,
      reason: '模板大广袖远长于新皮肤短袖与护臂',
    });

    // 2. Normal sheet emits `【轮廓缩减】`, while focused repaint with `skipEditRegions` suppresses conflicting rules on edited slot only.
    const normalNote = slotAlignmentSheetNote(
      {
        sheetIndex: 0,
        width: 1024,
        height: 1024,
        scale: 1,
        backgroundColor: '#21d921',
        slots: [
          { regionName: 'zuoxiaobi', x: 20, y: 40, width: 100, height: 120, label: sdLabels.get('zuoxiaobi') },
          { regionName: 'xiashen', x: 160, y: 40, width: 140, height: 160, label: sdLabels.get('xiashen') },
        ],
        detailLossWarning: false,
      },
      plan,
      sdLabels,
    );
    assert.match(normalNote, /【轮廓缩减】/u);
    assert.match(normalNote, /【多出结构合并】/u);
    assert.match(normalNote, /改短广袖/u);
    assert.match(normalNote, /胸甲绘制完整/u);

    const skippedEditNote = slotAlignmentSheetNote(
      {
        sheetIndex: 0,
        width: 1024,
        height: 1024,
        scale: 1,
        backgroundColor: '#21d921',
        slots: [
          { regionName: 'zuoxiaobi', x: 20, y: 40, width: 100, height: 120, label: sdLabels.get('zuoxiaobi') },
          { regionName: 'xiashen', x: 160, y: 40, width: 140, height: 160, label: sdLabels.get('xiashen') },
        ],
        detailLossWarning: false,
      },
      plan,
      sdLabels,
      { skipEditRegions: new Set(['zuoxiaobi']) },
    );
    assert.equal(skippedEditNote.includes('【轮廓缩减】'), false);
    assert.equal(skippedEditNote.includes('护臂菱晶'), false);
    assert.equal(skippedEditNote.includes('改短广袖'), false);
    assert.match(skippedEditNote, /胸甲绘制完整/u);

    // 3. `decomposePoseToTemplateParts` with `slotTrims` trims excess bottom pixels from `zuoxiaobi`
    //    while preserving the upper/bone-joint half cleanly.
    const originals = shuangdao.loadOriginals();
    const placements = new Map(sdParts.filter((p) => p.lane === 'character').map((p) => [p.regionName, freePlacement(p.region)]));
    const frame = buildRigPoseFrame(shuangdao.template, sdDoc, originals, {
      canvasSize: 1024,
      hiddenSlotIndices: new Set(weaponSlots(shuangdao.template, sdDoc)),
    }).frame;
    const pose = fakePoseImage(frame.guide, createImage(128, 128, [86, 112, 168, 255]), '#21d921');

    const untrimmed = decomposePoseToTemplateParts({
      template: shuangdao.template,
      doc: sdDoc,
      frame,
      pose,
      templateOriginals: originals,
      placements,
      targetRegions: new Set(['zuoxiaobi', 'xiabai']),
    });
    const trimmed = decomposePoseToTemplateParts({
      template: shuangdao.template,
      doc: sdDoc,
      frame,
      pose,
      templateOriginals: originals,
      placements,
      targetRegions: new Set(['zuoxiaobi', 'xiabai']),
      slotTrims: [
        { regionName: 'zuoxiaobi', trimEdges: ['bottom'], trimRatio: 0.48, reason: '修身短袖' },
        { regionName: 'xiabai', trimEdges: ['bottom'], trimRatio: 0.48, reason: '改短前裙摆' },
      ],
    });
    const untrimmedArm = untrimmed.decomposedParts.get('zuoxiaobi');
    const trimmedArm = trimmed.decomposedParts.get('zuoxiaobi');
    const untrimmedHem = untrimmed.decomposedParts.get('xiabai');
    const trimmedHem = trimmed.decomposedParts.get('xiabai');
    assert.ok(untrimmedArm && trimmedArm && untrimmedHem && trimmedHem);

    const splitHalfPixels = (img) => {
      let top = 0;
      let bottom = 0;
      for (let y = 0; y < img.height; y += 1) {
        for (let x = 0; x < img.width; x += 1) {
          if (img.rgba[(y * img.width + x) * 4 + 3] < 64) continue;
          if (y < img.height * 0.55) top += 1;
          else bottom += 1;
        }
      }
      return { top, bottom };
    };
    // Rigid forearm `zuoxiaobi` protects its child wrist joint (`lHand=13:zuoshou2`), trimming only overhang past wrist.
    const uArmPx = splitHalfPixels(untrimmedArm);
    const tArmPx = splitHalfPixels(trimmedArm);
    assert.ok(tArmPx.bottom < uArmPx.bottom, `expected wrist-protected cuff trim on zuoxiaobi (trimmed=${tArmPx.bottom} vs untrimmed=${uArmPx.bottom})`);
    assert.ok(tArmPx.top >= uArmPx.top * 0.70 && tArmPx.top > 50, `expected upper core anatomy preserved on zuoxiaobi (trimmedTop=${tArmPx.top} vs untrimmedTop=${uArmPx.top})`);
    // Oversized hanging front hem `xiabai` (no distal core joint) shrinks decisively on the bottom half while preserving upper waist anchor.
    const uHemPx = splitHalfPixels(untrimmedHem);
    const tHemPx = splitHalfPixels(trimmedHem);
    assert.ok(tHemPx.bottom < uHemPx.bottom * 0.72, `expected bottom trim on xiabai (trimmed=${tHemPx.bottom} vs untrimmed=${uHemPx.bottom})`);
    assert.ok(tHemPx.top >= uHemPx.top * 0.70 && tHemPx.top > 50, `expected upper anchor preserved on xiabai (trimmedTop=${tHemPx.top} vs untrimmedTop=${uHemPx.top})`);
  },

  case5SingleSlotPatchUpdatesOnlyTargetSlotOnPoseAndSilhouetteSheets() {
    assert.equal(canTrimAlignmentSlot({ lane: 'character', anatomyRole: 'r_sleeve' }), true);
    assert.equal(canTrimAlignmentSlot({ lane: 'character', anatomyRole: 'torso' }), true);
    assert.equal(canTrimAlignmentSlot({ lane: 'character', anatomyRole: 'head' }), false);
    assert.equal(canTrimAlignmentSlot({ lane: 'character', anatomyRole: 'r_hand' }), false);
    assert.equal(canTrimAlignmentSlot({ lane: 'character', anatomyRole: 'l_foot' }), false);
    assert.equal(canTrimAlignmentSlot({ lane: 'weapon', anatomyRole: 'weapon' }), false);

    const plan = {
      sheetIndex: 0,
      width: 220,
      height: 160,
      scale: 1,
      backgroundColor: '#21d921',
      labelBand: LABEL_BAND_PX,
      slots: [
        { regionName: 'yxiaobi', x: 16, y: 40, width: 64, height: 80, label: 'R SLEEVE' },
        { regionName: 'xiashen', x: 112, y: 40, width: 72, height: 80, label: 'TORSO' },
      ],
      detailLossWarning: false,
    };

    const fullSleeve = createImage(64, 80, [110, 90, 180, 255]);
    const fullTorso = createImage(72, 80, [190, 140, 90, 255]);
    const poseSheet = renderTransparentPartsSheet(plan, new Map([
      ['yxiaobi', fullSleeve],
      ['xiashen', fullTorso],
    ]));
    const silhouetteSheet = renderPureSilhouetteSheet(plan, new Map([
      ['yxiaobi', fullSleeve],
      ['xiashen', fullTorso],
    ]));

    // Erase the lower half of `yxiaobi` (y >= 40) while preserving upper pixels.
    const croppedSleeve = createImage(64, 80, [110, 90, 180, 255]);
    for (let y = 40; y < 80; y += 1) {
      for (let x = 0; x < 64; x += 1) {
        const idx = (y * 64 + x) * 4;
        croppedSleeve.rgba.fill(0, idx, idx + 4);
      }
    }

    const patched = patchSingleSlotOnSheets(plan, poseSheet, silhouetteSheet, 'yxiaobi', croppedSleeve);
    assert.ok(patched);

    // 1. Target slot upper pixels stay solid and lower erased pixels become transparent on Panel 2
    //    and exact `#21d921` background `(33, 217, 33, 255)` on Panel 3.
    const topTargetIdx = ((40 + 10) * plan.width + (16 + 10)) * 4;
    const botTargetIdx = ((40 + 60) * plan.width + (16 + 10)) * 4;
    assert.equal(patched.poseSheet.rgba[topTargetIdx + 3], 255, 'upper target pose pixels preserved');
    assert.equal(patched.poseSheet.rgba[botTargetIdx + 3], 0, 'erased bottom pose pixels cleared to alpha=0');
    assert.notEqual(patched.silhouetteSheet.rgba[topTargetIdx], 33, 'upper target silhouette pixels remain filled');
    assert.deepEqual(
      [...patched.silhouetteSheet.rgba.subarray(botTargetIdx, botTargetIdx + 4)],
      [33, 217, 33, 255],
      'erased bottom silhouette pixels restored to clean pure sheet background',
    );

    // 2. Sibling slot (`xiashen`) AND label band above `yxiaobi` remain 100% bit-identical.
    for (let y = 0; y < plan.height; y += 1) {
      for (let x = 0; x < plan.width; x += 1) {
        const inTarget = x >= 16 && x < 80 && y >= 40 && y < 120;
        if (inTarget) continue;
        const p = (y * plan.width + x) * 4;
        assert.deepEqual(
          [...patched.poseSheet.rgba.subarray(p, p + 4)],
          [...poseSheet.rgba.subarray(p, p + 4)],
          `poseSheet outside target slot changed at (${x},${y})`,
        );
        assert.deepEqual(
          [...patched.silhouetteSheet.rgba.subarray(p, p + 4)],
          [...silhouetteSheet.rgba.subarray(p, p + 4)],
          `silhouetteSheet outside target slot (sibling or label band) changed at (${x},${y})`,
        );
      }
    }
  },

  activeIdleFaceOverlayAbsorbsIntoFullHeadWhileNonIdleExpressionSwapsStayLocked() {
    // `主角1` non-idle hurt/skill expression swaps (`biao1..3`) have no active-in-idle face overlay, so they stay locked (`canOmit=false`).
    const hero1 = loadDistTemplate('主角1');
    const hero1Doc = readSkel(hero1.readBytes(hero1.runtime.skeletonPath));
    const hero1Slots = describeTemplateAlignmentSlots({ template: hero1.template, doc: hero1Doc });
    for (const r of ['biao1', 'biao2', 'biao3']) {
      assert.equal(hero1Slots.find((s) => s.regionName === r)?.canOmit, false, `主角1 non-idle ${r} stays locked`);
    }

    // `570玉藻前天狩` active-in-idle face overlay `z_wuguang` (separate from active `z_tou` HEAD) is omittable & cascades to `kaixing/shouji/siwang`.
    const customDir = path.resolve(codeRoot, '..', 'assets', 'templates', 'custom-4df4948facb0');
    const metaPath = path.join(customDir, 'template.json');
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const tpl = JSON.parse(fs.readFileSync(path.join(customDir, 'versions', `${meta.version}.json`), 'utf8'));
      const doc = readSkel(new Uint8Array(fs.readFileSync(path.join(customDir, 'files', ...tpl.runtimeSets[0].skeletonPath.split('/')))));
      const freshProf = buildTemplateRigProfile({ template: { ...tpl, custom: { ...tpl.custom, rigProfile: undefined } }, doc });
      const withFresh = { ...tpl, custom: { ...tpl.custom, rigProfile: freshProf, kinds: Object.fromEntries(Object.entries(freshProf.partRoles).map(([k, v]) => [k, v.kind])) } };
      const slots = describeTemplateAlignmentSlots({ template: withFresh, doc, rigProfile: freshProf });
      assert.equal(slots.find((s) => s.regionName === 'z_wuguang')?.anatomyRole, 'face_swap');
      assert.equal(slots.find((s) => s.regionName === 'z_wuguang')?.canOmit, true, 'active-in-idle face overlay z_wuguang is omittable in free mode');
      const plan = sanitizeAndEnforceSlotAlignment(null, slots, { poseIndex: 0, baselineOmitted: new Set(['z_wuguang']) });
      for (const expr of ['z_wuguang', 'kaixing', 'shouji', 'siwang']) {
        assert.ok(plan.omittedRegions.includes(expr), `570 face overlay switch-group cascades omission to ${expr}`);
      }
      assert.ok(!plan.omittedRegions.includes('z_shenti'), '570 true torso z_shenti stays locked');
      assert.ok(!plan.omittedRegions.includes('z_tou'), '570 primary head z_tou stays locked');
    }
  },
});
