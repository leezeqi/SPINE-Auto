#!/usr/bin/env node
// Phase 2 Verification Suite: `TemplateRigProfile` multi-source auto-calibration across all 17 built-in
// + 43 uploaded custom templates, plus VLM analysis host protocol & fallback tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCalibrationContactSheets,
  normalizeVlmCalibrationPatch,
} from '../src/modules/reskin/core/calibrationSheet.ts';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { detectClothChains } from '../src/modules/reskin/core/clothChains.ts';
import { cutFreePart, FREE_GUIDE_DISTANCE, renderGripPoseGuidePart } from '../src/modules/reskin/core/freePart.ts';
import { analyzeHandTopology, buildLiveAttachmentIndex } from '../src/modules/reskin/core/handTopology.ts';
import { buildTemplateDna } from '../src/modules/reskin/core/templateDna.ts';
import { channelDistance, createImage, parseHexColor } from '../src/modules/reskin/core/image.ts';
import { KEY_NEAR } from '../src/modules/reskin/core/keying.ts';
import { calibrateTemplateDraft } from '../src/modules/reskin/core/partKinds.ts';
import { buildDominantMeshBoneMap, buildTemplateRigProfile } from '../src/modules/reskin/core/rigProfiler.ts';
import { buildSlotLabels, chineseSlotLabelOf, slotLabelOf } from '../src/modules/reskin/core/slotLabels.ts';
import { attachmentPath } from '../src/modules/reskin/core/weaponSkeleton.ts';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import { createVlmAnalysisHost } from './host-modules/vlmAnalysisHost.mjs';
import { codeRoot, loadDistTemplate, readDistCatalog, runTests } from './reskin-test-lib.mjs';

function listUploadedTemplateMeta() {
  const customRoot = path.resolve(codeRoot, '..', 'assets', 'templates');
  if (!fs.existsSync(customRoot)) return [];
  const out = [];
  for (const dir of fs.readdirSync(customRoot)) {
    if (!/^custom-[0-9a-f]{12}$/u.test(dir)) continue;
    const place = path.join(customRoot, dir);
    const entryPath = path.join(place, 'template.json');
    if (!fs.existsSync(entryPath)) continue;
    const entry = JSON.parse(fs.readFileSync(entryPath, 'utf8'));
    const verPath = path.join(place, 'versions', `${entry.version}.json`);
    if (!fs.existsSync(verPath)) continue;
    out.push({ dir, place, entry, verPath, templateKey: `${entry.code}${entry.name}` });
  }
  return out;
}

function loadOneUploadedTemplate(meta) {
  const template = JSON.parse(fs.readFileSync(meta.verPath, 'utf8'));
  template.templateKey = meta.templateKey;
  template.custom = { ...template.custom, name: meta.entry.name, code: meta.entry.code };
  const skelPath = path.join(meta.place, 'files', ...template.runtimeSets[0].skeletonPath.split('/'));
  if (!fs.existsSync(skelPath)) return null;
  const skelBytes = new Uint8Array(fs.readFileSync(skelPath));
  return { template, doc: readSkel(skelBytes), skelBytes, place: meta.place, entry: meta.entry };
}

function* iterUploadedTemplates() {
  for (const meta of listUploadedTemplateMeta()) {
    const loaded = loadOneUploadedTemplate(meta);
    if (loaded) yield loaded;
  }
}

function loadUploadedTemplateById(templateId) {
  const meta = listUploadedTemplateMeta().find((m) => m.dir === templateId);
  return meta ? loadOneUploadedTemplate(meta) : null;
}

function loadUploadedTemplateByKey(templateKey) {
  const meta = listUploadedTemplateMeta().find((m) => m.templateKey === templateKey);
  return meta ? loadOneUploadedTemplate(meta) : null;
}

await runTests({
  calibratesAllShippedAndUploadedTemplatesCleanly() {
    const shipped = readDistCatalog().templates;
    assert.equal(shipped.length, 17);
    for (const tpl of shipped) {
      const loaded = loadDistTemplate(tpl.templateId);
      const doc = readSkel(loaded.readBytes(loaded.runtime.skeletonPath));
      const profile = buildTemplateRigProfile({ template: tpl, doc });
      assert.equal(profile.schemaVersion, 1);
      assert.equal(profile.facing, 'right', `${tpl.templateId} facing`);
      assert.ok(profile.coreBones.head !== undefined, `${tpl.templateId} head bone detected`);
      assert.ok(profile.anchors.groundWorldY !== undefined && Number.isFinite(profile.anchors.groundWorldY));
    }

    for (const { template, doc } of iterUploadedTemplates()) {
      const calibrated = calibrateTemplateDraft(template, doc);
      const { rigProfile, kinds, labels } = calibrated;
      assert.equal(rigProfile.schemaVersion, 1, template.templateKey);
      assert.ok(['humanoid', 'mounted_composite', 'quadruped_creature'].includes(rigProfile.archetype));
      assert.ok(['right', 'left', 'front'].includes(rigProfile.facing));
      assert.ok(
        Object.values(rigProfile.partRoles).some((role) => role.kind === 'head' && !role.isUnused),
        `${template.templateKey} must have at least 1 active head part`,
      );

      // Verify atlas-rectangle lane invariant required by templateLibraryHost.mjs (`TEMPLATE_KINDS_SHARED`).
      const parts = template.runtimeSets[0].parts;
      for (const p of parts) {
        assert.ok(Object.hasOwn(kinds, p.regionName), `${template.templateKey} missing kind for ${p.regionName}`);
        if (p.attachmentUses.length === 0) {
          assert.equal(rigProfile.partRoles[p.regionName].isUnused, true, `${template.templateKey} dead slice ${p.regionName}`);
        }
      }
      const withProfile = {
        ...template,
        custom: { ...template.custom, kinds, labels, rigProfile, faces: calibrated.faces, idleAnimation: calibrated.idleAnimation },
      };
      const classified = classifyParts(withProfile);
      for (const p of parts) {
        if (p.attachmentUses.length === 0) {
          const c = classified.find((item) => item.regionName === p.regionName);
          assert.equal(c?.lane, 'effect', `${template.templateKey} dead slice ${p.regionName} must stay out of character/weapon sheets`);
        }
      }
    }
  },

  stressTestsRealWorldUploadedFailures() {
    // 1. `225于禁` (`custom-b78a865c4d47`): 56 unreferenced dead regions purged from character sheets, `sanjiaoku1` is WAIST not FOOT!
    const yujin = loadUploadedTemplateById('custom-b78a865c4d47');
    if (yujin) {
      const cal = calibrateTemplateDraft(yujin.template, yujin.doc);
      const unusedCount = Object.values(cal.rigProfile.partRoles).filter((r) => r.isUnused).length;
      assert.equal(unusedCount, 56, `225于禁 expected 56 dead slices flagged unused, got ${unusedCount}`);
      assert.equal(cal.rigProfile.partRoles.sanjiaoku1?.label, 'WAIST', '225于禁 sanjiaoku1 is WAIST, not FOOT');
      const upgraded = { ...yujin.template, custom: { ...yujin.template.custom, ...cal } };
      const charCount = classifyParts(upgraded).filter((p) => p.lane === 'character').length;
      assert.ok(charCount > 0 && charCount <= 45, `225于禁 active character parts cleaned to ${charCount}`);
    }

    // 2. `502魔神司马懿-tx` (`custom-a915980432d6`):
    //    - 34 `kl_*` summoned giant skeleton demon parts cleanly isolated as `effect` (`召唤物`, NOT character body/pants/hair!);
    //    - `eff/*` animated sequence parts kept as `effect`, while non-folder `normal + additive` shared core parts are rescued;
    //    - Fake 44 cloth chains drastically filtered down to only Sima Yi's true soft chains!
    const simayi = loadUploadedTemplateById('custom-a915980432d6');
    if (simayi) {
      const cal = calibrateTemplateDraft(simayi.template, simayi.doc);
      const klInChar = Object.entries(cal.rigProfile.partRoles)
        .filter(([name, role]) => /^kl_/iu.test(name) && role.kind !== 'effect');
      assert.equal(klInChar.length, 0, `502司马懿 kl_* summoned demon parts isolated out of character sheets: ${klInChar.map(([n]) => n)}`);
      assert.equal(cal.rigProfile.archetype, 'humanoid', '502魔神司马懿-tx archetype');
      assert.equal(cal.rigProfile.partRoles.s_tou?.kind, 'head', '502司马懿 human head s_tou detected');
      assert.equal(cal.rigProfile.partRoles.z_shenti?.kind, 'body', '502司马懿 human torso z_shenti detected');
      const simayiBase = loadUploadedTemplateById('custom-c512e00e16e6');
      if (simayiBase) {
        const baseCal = calibrateTemplateDraft(simayiBase.template, simayiBase.doc);
        assert.equal(baseCal.rigProfile.archetype, 'humanoid', '502魔神司马懿 (surname 司马) must stay humanoid, not quadruped_creature');
      }
      const upgraded = { ...simayi.template, custom: { ...simayi.template.custom, ...cal } };
      const chains = detectClothChains(upgraded, simayi.doc);
      assert.ok(chains.length <= 12, `502司马懿 fake 44 cloth chains reduced to ${chains.length}`);

      // Also verify non-folder `normal + additive` breathing-glow core part rescue!
      const syntheticGlowTpl = structuredClone(simayi.template);
      const shentiPart = syntheticGlowTpl.runtimeSets[0].parts.find((p) => p.regionName === 'z_shenti');
      if (shentiPart && shentiPart.attachmentUses.length) {
        shentiPart.attachmentUses.push({ ...shentiPart.attachmentUses[0], slotName: 'z_shenti_glow', blendMode: 'additive' });
        const glowCal = calibrateTemplateDraft(syntheticGlowTpl, simayi.doc);
        assert.equal(glowCal.rigProfile.partRoles.z_shenti.kind, 'body', 'normal+additive core part rescued into body');
        assert.equal(glowCal.rigProfile.partRoles.z_shenti.sharedAdditiveGlow, true);
      }
    }

    // 3. `211祝融` (`custom-06c8ea9a4e97`):
    //    - Detected as `mounted_composite` (`J_Z_*` rooster mount + `mao1`/`mao2` rooster crest isolated as `mount`, NOT `weapon`!);
    //    - `Yniao_*` companion hawk isolated out of character body;
    //    - 33 fake limb/bird-leg cloth chains reduced cleanly!
    const zhurong = loadUploadedTemplateById('custom-06c8ea9a4e97');
    if (zhurong) {
      const cal = calibrateTemplateDraft(zhurong.template, zhurong.doc);
      assert.equal(cal.rigProfile.archetype, 'mounted_composite', '211祝融 mounted_composite');
      if (cal.rigProfile.partRoles.mao1) {
        assert.equal(cal.rigProfile.partRoles.mao1.kind, 'mount', '211祝融 mao1 on rooster head is mount, not weapon');
      }
      const upgraded = { ...zhurong.template, custom: { ...zhurong.template.custom, ...cal } };
      const chains = detectClothChains(upgraded, zhurong.doc);
      assert.ok(chains.length <= 12, `211祝融 fake 33 cloth chains reduced to ${chains.length}`);
    }

    // 4. `6029周瑜` (`custom-d7980720749d`): `z_fatou`/`fatou1` detected as `head`, `z_toukui1` (helmet) != PANTS, `z_maomao` (fur collar) != WEAPON!
    const zhouyu = loadUploadedTemplateById('custom-d7980720749d');
    if (zhouyu) {
      const cal = calibrateTemplateDraft(zhouyu.template, zhouyu.doc);
      assert.equal(cal.rigProfile.partRoles.z_fatou?.kind, 'head', '6029周瑜 z_fatou detected as head');
      assert.notEqual(cal.rigProfile.partRoles.z_toukui1?.label, 'PANTS', '6029周瑜 z_toukui1 helmet is not PANTS');
      assert.notEqual(cal.rigProfile.partRoles.z_maomao?.kind, 'weapon', '6029周瑜 z_maomao fur collar is not WEAPON');
    }

    // 5. `234孟获` (`custom-11f0f4dec4ca`): `bq_zidle*` detected as `head`, `wq*` detected as `weapon`, `bk_leftjian3` is shoulder armor (`SHLDR`), NOT `WEAPON`!
    const menghuo = loadUploadedTemplateById('custom-11f0f4dec4ca');
    if (menghuo) {
      const cal = calibrateTemplateDraft(menghuo.template, menghuo.doc);
      const upgraded = { ...menghuo.template, custom: { ...menghuo.template.custom, ...cal } };
      assert.equal(cal.rigProfile.partRoles.bq_zidle?.kind, 'head', '234孟获 bq_zidle detected as head');
      assert.equal(cal.rigProfile.partRoles.wq?.kind, 'weapon', '234孟获 wq detected as weapon');
      assert.notEqual(cal.rigProfile.partRoles.bk_leftjian3?.kind, 'weapon', '234孟获 bk_leftjian3 is shoulder armor, not weapon');
      assert.match(slotLabelOf(upgraded, 'bk_leftjian3'), /SHLDR|HIP/u);
    }

    // 5b. `210南蛮女卫` (`custom-39fdd8f89ff9`): opaque numbered rig `znv*` + `l2` head + `wuqi1`/`wuqi2` bone weapon `znv40_1` + back hair `znv6`/`znv37` NOT mislabeled as arms!
    const nanman = loadUploadedTemplateById('custom-39fdd8f89ff9');
    if (nanman) {
      const cal = calibrateTemplateDraft(nanman.template, nanman.doc);
      assert.equal(cal.rigProfile.coreBones.head, 19, '210南蛮女卫 head hub bone 19 (znv11)');
      assert.equal(cal.rigProfile.partRoles.l2?.kind, 'head', '210南蛮女卫 l2 detected as HEAD');
      assert.equal(cal.rigProfile.partRoles.l2?.label, 'HEAD', '210南蛮女卫 l2 labeled HEAD');
      assert.equal(cal.rigProfile.partRoles.znv40_1?.kind, 'weapon', '210南蛮女卫 znv40_1 sword on wuqi1 bone detected as weapon');
      assert.equal(cal.rigProfile.partRoles.znv6?.anatomyRole, 'back_hair', '210南蛮女卫 znv6 flowing hair is back_hair, not L ARM/ARMOR');
      assert.equal(cal.rigProfile.partRoles.znv37?.anatomyRole, 'back_hair', '210南蛮女卫 znv37 flowing hair is back_hair, not TORSO');
      assert.equal(cal.rigProfile.partRoles.znv16?.kind, 'limb', '210南蛮女卫 znv16 hand detected as limb');
      assert.equal(cal.rigProfile.partRoles.znv33?.kind, 'limb', '210南蛮女卫 znv33 hand detected as limb');
    }

    // 6. `一级马` (`custom-28568cd87887`) & `212肥鸡` (`custom-64e7cbcff701`): creature archetype!
    for (const creatureId of ['custom-28568cd87887', 'custom-64e7cbcff701']) {
      const item = loadUploadedTemplateById(creatureId);
      if (item) {
        const cal = calibrateTemplateDraft(item.template, item.doc);
        assert.equal(cal.rigProfile.archetype, 'quadruped_creature', `${item.template.templateKey} archetype`);
      }
    }
  },

  async vlmAnalysisHostFormatsResponsesAndParsesJson() {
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

    let seenUrl = '';
    let seenHeaders = null;
    let seenPayload = null;
    const host = createVlmAnalysisHost({
      sessions: fakeSessions,
      assertPublicProviderEndpoint: async () => {},
      fetchImpl: async (url, init) => {
        seenUrl = url;
        seenHeaders = init.headers;
        seenPayload = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            output_text: '```json\n{"archetype":"humanoid","facing":"right","partRoles":{"bk_leftjian3":{"kind":"body","anatomyRole":"shoulder_armor","label":"L SHLDR"}}}\n```',
          }),
        };
      },
    });

    const choicesRes = host.listChoices('s1');
    assert.equal(choicesRes.status, 200);
    assert.equal(choicesRes.body.choices.length, 1);
    assert.equal(choicesRes.body.choices[0].remoteModelId, 'gpt-6.3-astra');

    const analyzed = await host.analyze('s1', {
      task: 'template-rig-calibration',
      images: [{ label: 'pose', pngBase64: 'AQIDBA==' }],
      context: { parts: [{ regionName: 'bk_leftjian3' }] },
    });
    assert.equal(analyzed.status, 200);
    assert.equal(analyzed.body.ok, true);
    assert.equal(analyzed.body.modelId, 'gpt-6.3-astra');
    assert.equal(analyzed.body.data.facing, 'right');
    assert.equal(analyzed.body.data.partRoles.bk_leftjian3.label, 'L SHLDR');
    assert.equal(seenUrl, 'https://www.dmxapi.cn/v1/responses');
    assert.equal(seenHeaders.Authorization, 'sk-fake-test-credential-only');
    assert.equal(seenPayload.model, 'gpt-6.3-astra');

    // Multi-image contact-sheet calibration prompt + P01..PN tag / regionName patch normalization.
    const zhenji = loadDistTemplate('6019甄姬');
    const zhenjiDoc = readSkel(zhenji.readBytes(zhenji.runtime.skeletonPath));
    const zhenjiRig = buildTemplateRigProfile({ template: zhenji.template, doc: zhenjiDoc });
    const originals = new Map();
    for (const [k, img] of zhenji.loadOriginals()) {
      if (img) originals.set(k, img);
    }
    const contact = buildCalibrationContactSheets({
      template: zhenji.template,
      doc: zhenjiDoc,
      rigProfile: zhenjiRig,
      pictures: originals,
    });
    assert.ok(contact.sheets.length >= 1 && contact.sheets.length <= 4, 'contact sheets rendered');
    assert.equal(contact.items[0].tag, 'P01');
    assert.ok(contact.items.every((it) => it.boneName.length > 0 && it.slotName.length > 0));

    const analyzedMulti = await host.analyze('s1', {
      task: 'template-rig-calibration',
      images: [
        { label: 'idle-pose', pngBase64: 'AQIDBA==' },
        { label: 'parts-contact-sheet-1', pngBase64: 'AQIDBA==' },
      ],
      context: { hasContactSheets: true, parts: contact.items.slice(0, 4) },
    });
    assert.equal(analyzedMulti.status, 200);
    assert.equal(seenPayload.input[0].content.length, 3, '1 text prompt + 2 PNG images sent');
    assert.match(seenPayload.input[0].content[0].text, /parts-contact-sheet/u, 'contact-sheet visual cross-check instructions included');

    const normalized = normalizeVlmCalibrationPatch(
      {
        archetype: 'humanoid',
        facing: 'right',
        partRoles: {
          P01: { kind: 'head', anatomyRole: 'head', label: 'HEAD' },
          [`P02: ${contact.items[1].regionName}`]: { kind: 'body', anatomyRole: 'front_hair', label: 'P02' }, // accidental tag echo rejected
          [contact.items[2].regionName]: { kind: 'ornament', anatomyRole: 'ornament', label: 'l earring' },
          unknown_fake_region: { kind: 'weapon', anatomyRole: 'weapon', label: 'WEAPON' },
        },
        disabledSoftChainRegions: ['P01', 'unknown_fake_region'],
      },
      contact.items,
      zhenji.template.runtimeSets[0].parts.map((p) => p.regionName),
    );
    assert.equal(normalized.partRoles?.[contact.items[0].regionName]?.label, 'HEAD');
    assert.equal(normalized.partRoles?.[contact.items[1].regionName]?.kind, 'body');
    assert.equal(normalized.partRoles?.[contact.items[1].regionName]?.label, undefined, 'accidental P02 tag echo rejected from label');
    assert.equal(normalized.partRoles?.[contact.items[2].regionName]?.label, 'L EARRING');
    assert.equal(normalized.partRoles?.unknown_fake_region, undefined, 'unknown region dropped');
    assert.deepEqual(normalized.disabledSoftChainRegions, [contact.items[0].regionName]);

    // Verify 0 duplicate character labels & 100% clean Chinese translation across all 17 built-in + 43 uploaded templates.
    for (const tpl of readDistCatalog().templates) {
      const parts = classifyParts(tpl);
      const labels = buildSlotLabels(tpl, parts);
      const charLabels = parts.filter((p) => p.lane === 'character').map((p) => labels.get(p.regionName));
      assert.equal(new Set(charLabels).size, charLabels.length, `${tpl.templateId} duplicate character labels`);
      for (const lbl of charLabels) {
        const cn = chineseSlotLabelOf(lbl);
        assert.ok(!/[A-Z]{2,}/u.test(cn), `${tpl.templateId} untranslated Chinese label: ${lbl} -> ${cn}`);
      }
    }
    for (const { template, doc } of iterUploadedTemplates()) {
      const cal = calibrateTemplateDraft({ ...template, custom: { ...template.custom, rigProfile: undefined, labels: undefined } }, doc);
      if (cal.rigProfile.coreBones.lHand !== undefined && cal.rigProfile.coreBones.rHand !== undefined) {
        assert.notEqual(
          cal.rigProfile.coreBones.lHand,
          cal.rigProfile.coreBones.rHand,
          `${template.templateKey} lHand and rHand must never collide on one bone`,
        );
      }
      const upgraded = { ...template, custom: { ...template.custom, kinds: cal.kinds, labels: undefined, rigProfile: cal.rigProfile } };
      const parts = classifyParts(upgraded);
      const labels = buildSlotLabels(upgraded, parts);
      const charLabels = parts.filter((p) => p.lane === 'character').map((p) => labels.get(p.regionName));
      assert.equal(new Set(charLabels).size, charLabels.length, `${template.templateKey} duplicate character labels`);
      for (const lbl of charLabels) {
        const cn = chineseSlotLabelOf(lbl);
        assert.ok(!/[A-Z]{2,}/u.test(cn), `${template.templateKey} untranslated Chinese label: ${lbl} -> ${cn}`);
      }
    }

    // Verify dead leftover attachments and swapped L/R hand labels are fixed across problem custom templates.
    const checkHandRole = (tplKey, regionName, expectedAnatomyRole, expectedLabelPrefix) => {
      const item = loadUploadedTemplateByKey(tplKey);
      if (!item) return;
      const cal = calibrateTemplateDraft({ ...item.template, custom: { ...item.template.custom, rigProfile: undefined, labels: undefined } }, item.doc);
      const upgraded = { ...item.template, custom: { ...item.template.custom, kinds: cal.kinds, labels: undefined, rigProfile: cal.rigProfile } };
      const handTopo = analyzeHandTopology({ template: upgraded, doc: item.doc, rigProfile: cal.rigProfile });
      const labels = buildSlotLabels(upgraded, classifyParts(upgraded), undefined, undefined, handTopo);
      assert.equal(cal.rigProfile.partRoles[regionName]?.anatomyRole, expectedAnatomyRole, `${tplKey}:${regionName} anatomyRole`);
      assert.ok((labels.get(regionName) ?? '').startsWith(expectedLabelPrefix), `${tplKey}:${regionName} label=${labels.get(regionName)} expected prefix ${expectedLabelPrefix}`);
    };
    checkHandRole('6009沙摩柯', 'youshou_z', 'r_hand', 'R HAND');
    checkHandRole('6009沙摩柯', 'zuoshou_z', 'l_hand', 'L HAND');
    checkHandRole('6009沙摩柯', 'sho', 'l_hand', 'L FINGERS');
    checkHandRole('224李傕', 'youshou_z', 'r_hand', 'R HAND');
    checkHandRole('224李傕', 'zuoshou_z', 'l_hand', 'L HAND');
    checkHandRole('6006华雄', 'youshou_zz', 'r_hand', 'R HAND');
    checkHandRole('6006华雄', 'zuoshou_z', 'l_hand', 'L HAND');
    checkHandRole('6017典韦', 'youshouce1', 'r_hand', 'R FINGERS');
    checkHandRole('6017典韦', 'youshouce2', 'r_hand', 'R HAND');
    checkHandRole('6017典韦', 'zuoshou1', 'l_hand', 'L FINGERS');
    checkHandRole('6017典韦', 'zuoshou2', 'l_hand', 'L HAND');
    checkHandRole('225于禁', 'youshouzhang1', 'r_hand', 'R HAND');
    checkHandRole('225于禁', 'zuoshouzhang1', 'l_hand', 'L HAND');
    checkHandRole('227长戟兵', 'zuoshou_c', 'l_hand', 'L HAND');
    checkHandRole('227长戟兵', 'zuozhi1_c', 'l_hand', 'L FINGERS');
    checkHandRole('227长戟兵', 'shou1', 'r_hand', 'R HAND');
    checkHandRole('227长戟兵', 'shou11', 'r_hand', 'R FINGERS');
    checkHandRole('6007李典', 'sho1', 'r_hand', 'R HAND');
    checkHandRole('6007李典', 'zhen_zuoshuo', 'l_hand', 'L HAND');
    checkHandRole('223刺客兵', 'sho1', 'r_hand', 'R FINGERS');
    checkHandRole('223刺客兵', 'sho2', 'r_hand', 'R HAND');
    checkHandRole('223刺客兵', 'zhen_zuoshuo', 'l_hand', 'L HAND');
  },

  gripPoseGuideRendersSubKeyMonochromeLineworkAndKeysOutCleanly() {
    const bgHex = '#22cc44';
    const bg = parseHexColor(bgHex);
    const src = createImage(40, 40);
    // Broad barbarian hand with dark finger creases and bright knuckles
    for (let y = 6; y < 34; y += 1) {
      for (let x = 6; x < 34; x += 1) {
        const isCrease = y === 15 || y === 22;
        const rgb = isCrease ? [55, 38, 32] : [228, 186, 158];
        src.rgba.set([...rgb, 255], (y * 40 + x) * 4);
      }
    }
    const guide = renderGripPoseGuidePart(src, bgHex, false);
    const tones = new Set();
    let minShift = Infinity;
    let maxShift = 0;
    for (let i = 0; i < 40 * 40; i += 1) {
      const dist = channelDistance(guide.rgba, i * 4, bg);
      if (dist > 0) {
        minShift = Math.min(minShift, dist);
        maxShift = Math.max(maxShift, dist);
        tones.add(`${guide.rgba[i * 4]},${guide.rgba[i * 4 + 1]},${guide.rgba[i * 4 + 2]}`);
      }
    }
    assert.ok(minShift >= 18 && maxShift <= FREE_GUIDE_DISTANCE && maxShift < KEY_NEAR, `guide channelDistance in [18, 44]: [${minShift}, ${maxShift}]`);
    assert.ok(tones.size >= 2, `grip guide preserves finger shading contrast (${tones.size} tones)`);

    // Simulate slender target hand painted ONLY in center [12..28, 10..30] while outer pixels remain untouched guide -> keyOut strips outer guide cleanly!
    const sheet = createImage(60, 60, [...bg, 255]);
    for (let y = 0; y < 40; y += 1) {
      for (let x = 0; x < 40; x += 1) {
        sheet.rgba.set(guide.rgba.subarray((y * 40 + x) * 4, (y * 40 + x) * 4 + 4), ((10 + y) * 60 + (10 + x)) * 4);
      }
    }
    for (let y = 10; y < 30; y += 1) {
      for (let x = 12; x < 28; x += 1) {
        sheet.rgba.set([240, 208, 192, 255], ((10 + y) * 60 + (10 + x)) * 4);
      }
    }
    const cut = cutFreePart({ regionName: 'sho', x: 10, y: 10, width: 40, height: 40 }, sheet, bg, src);
    assert.equal(cut.suspect, false, 'slender repainted grip hand is not flagged suspect');
    assert.equal(cut.image.rgba[(7 * 40 + 7) * 4 + 3], 0, 'untouched guide pixel near old broad contour keys out to 0 alpha');
    assert.equal(cut.image.rgba[(20 * 40 + 20) * 4 + 3], 255, 'newly painted slender hand core stays solid');
  },

  garmentTaxonomyWideSleevesAndUploadedLiRuLabels() {
    const check = (templateId, expected) => {
      const loaded = loadDistTemplate(templateId);
      const doc = readSkel(loaded.readBytes(loaded.runtime.skeletonPath));
      const profile = buildTemplateRigProfile({ template: loaded.template, doc });
      const labels = buildSlotLabels({ ...loaded.template, custom: { ...loaded.template.custom, rigProfile: profile } }, classifyParts(loaded.template));
      for (const [region, pattern] of expected) {
        assert.match(labels.get(region) ?? '', pattern, `${templateId}:${region} label`);
      }
    };
    check('500魔神张飞', [['z_datuijia1', /LEG ARMOR/u], ['z_sheng1', /RIBBON/u]]);
    check('506魔神张角', [['00z_36', /L SLEEVE/u], ['00z_44', /R SLEEVE/u]]);

    const liru = loadUploadedTemplateById('custom-3242dab39074');
    if (liru) {
      const profile = buildTemplateRigProfile({ template: liru.template, doc: liru.doc });
      const parts = classifyParts(liru.template);
      const labels = buildSlotLabels({ ...liru.template, custom: { ...liru.template.custom, rigProfile: profile } }, parts);
      assert.equal(labels.get('yxiaobi'), 'R SLEEVE');
      assert.equal(labels.get('zxiaobi'), 'L SLEEVE');
      assert.equal(labels.get('shen'), 'TORSO');
      assert.equal(labels.get('yi'), 'LAPEL');
      assert.equal(labels.get('yi3'), 'INNER HEM');
      const torsoCount = parts.filter((p) => p.lane === 'character' && labels.get(p.regionName) === 'TORSO').length;
      assert.equal(torsoCount, 1, 'exactly one canonical TORSO label on 232李儒');
    }

    for (const { template, doc } of iterUploadedTemplates()) {
      const isAuto = !template.custom?.rigProfile || template.custom.rigProfile.calibratedBy === 'auto-topology';
      if (isAuto) {
        assert.equal(template.custom?.rigProfile?.facing ?? 'right', 'right', `${template.templateKey} saved auto-profile facing must be right`);
        const cal = calibrateTemplateDraft(template, doc);
        assert.equal(cal.rigProfile.facing, 'right', `${template.templateKey} calibrated facing must default to right`);
      }
    }
  },

  enforcesGlobal60TemplateTopologyAndLabelInvariants() {
    const isDesc = (doc, bone, anc) => {
      if (anc === undefined || anc < 0 || bone < 0) return false;
      for (let at = bone, g = 0; at >= 0 && g <= doc.bones.length; at = doc.bones[at].parent, g += 1) {
        if (at === anc) return true;
      }
      return false;
    };
    const isLimbConnected = (doc, parent, child) => {
      if (parent === undefined || child === undefined || parent <= 0 || child <= 0 || parent === child) return false;
      if (isDesc(doc, child, parent)) return true;
      return (doc.ik ?? []).some((ik) => (
        ik.bones.includes(parent)
        && ik.target > 0
        && (child === ik.target || isDesc(doc, child, ik.target))
      ));
    };

    const verifyRigInvariants = (key, template, doc, prof) => {
      const live = buildLiveAttachmentIndex(doc, prof.idleAnimation, prof.idleReferenceTime);
      const domMeshBone = buildDominantMeshBoneMap(doc, live);
      const withProf = {
        ...template,
        custom: {
          ...(template.custom ?? {}),
          rigProfile: prof,
          kinds: Object.fromEntries(Object.entries(prof.partRoles).map(([k, v]) => [k, v.kind])),
        },
      };
      const parts = classifyParts(withProf);
      const handTopo = analyzeHandTopology({ template: withProf, doc, rigProfile: prof, liveIndex: live });
      const chains = detectClothChains(withProf, doc);
      const chainMap = new Map(chains.map((c) => [c.regionName, c]));
      const labels = buildSlotLabels(withProf, parts, undefined, chainMap, handTopo);
      const dna = buildTemplateDna(withProf, doc, { rigProfile: prof });
      const compRegions = new Set(dna.companions.flatMap((c) => c.regions));
      const cb = prof.coreBones;

      // Active idle head must exist and stay unique on every template (single primary HEAD slot).
      const activeHeads = Object.entries(prof.partRoles).filter(([, r]) => r.kind === 'head' && !r.isUnused && r.idleHint?.active);
      assert.ok(activeHeads.length >= 1, `${key}: must have >= 1 active idle head`);
      if (prof.archetype !== 'quadruped_creature') {
        const activeHeadSlots = new Set(activeHeads.map(([rn]) => live.primaryUseOf(rn)?.slotIndex).filter((s) => s !== undefined));
        assert.equal(activeHeadSlots.size, 1, `${key}: must have exactly 1 active idle head slot (got ${activeHeads.map(([rn]) => rn).join(', ')})`);
      }

      if (prof.archetype !== 'quadruped_creature') {
        const checkChain = (name, u, m, t) => {
          if (u !== undefined && m !== undefined) assert.ok(isLimbConnected(doc, u, m), `${key}: ${name} U(${u})->M(${m}) broken`);
          if (m !== undefined && t !== undefined) assert.ok(isLimbConnected(doc, m, t), `${key}: ${name} M(${m})->T(${t}) broken`);
          if (u !== undefined && m === undefined && t !== undefined) assert.ok(isLimbConnected(doc, u, t), `${key}: ${name} U(${u})->T(${t}) broken`);
        };
        checkChain('L_ARM', cb.lUpperArm, cb.lForearm, cb.lHand);
        checkChain('R_ARM', cb.rUpperArm, cb.rForearm, cb.rHand);
        checkChain('L_LEG', cb.lThigh, cb.lShin, cb.lFoot);
        checkChain('R_LEG', cb.rThigh, cb.rShin, cb.rFoot);

        const coreKeys = ['head', 'lUpperArm', 'lForearm', 'lHand', 'rUpperArm', 'rForearm', 'rHand', 'lThigh', 'lShin', 'lFoot', 'rThigh', 'rShin', 'rFoot'];
        const seenCoreBone = new Map();
        for (const ck of coreKeys) {
          const b = cb[ck];
          if (b === undefined) continue;
          assert.equal(seenCoreBone.has(b), false, `${key}: duplicate core bone ${b} shared by ${seenCoreBone.get(b)} and ${ck}`);
          seenCoreBone.set(b, ck);
        }

        for (const [rn] of activeHeads) {
          const u = live.primaryUseOf(rn);
          const eb = domMeshBone.get(rn) ?? u?.boneIndex ?? -1;
          if (u && cb.head !== undefined) {
            assert.ok(eb === cb.head || isDesc(doc, eb, cb.head), `${key}: coreBones.head=${cb.head} must own active head ${rn} on bone ${eb}`);
          }
        }

        const activeProtagTorsos = Object.entries(prof.partRoles).filter(([rn, r]) => (
          !r.isUnused && !compRegions.has(rn) && r.anatomyRole === 'torso' && r.label === 'TORSO' && r.idleHint?.active
        ));
        assert.ok(activeProtagTorsos.length >= 1, `${key}: must have >= 1 active protagonist TORSO`);
      }

      const hasArms = cb.lUpperArm !== undefined || cb.rUpperArm !== undefined || cb.lForearm !== undefined || cb.rForearm !== undefined;
      for (const p of parts) {
        if (p.lane !== 'character') continue;
        const rn = p.regionName;
        const lbl = labels.get(rn) ?? '';
        const role = prof.partRoles[rn];
        if (!role || role.isUnused || compRegions.has(rn)) continue;
        const u = live.primaryUseOf(rn);
        const b = domMeshBone.get(rn) ?? u?.boneIndex ?? -1;
        const ny = role.idleHint?.ny;

        if (prof.archetype !== 'quadruped_creature' && hasArms && ['l_sleeve', 'r_sleeve', 'l_forearm', 'r_forearm'].includes(role.anatomyRole)) {
          const onArm = isDesc(doc, b, cb.lUpperArm) || isDesc(doc, b, cb.lForearm) || isDesc(doc, b, cb.lHand)
            || isDesc(doc, b, cb.rUpperArm) || isDesc(doc, b, cb.rForearm) || isDesc(doc, b, cb.rHand);
          let armW = 0;
          let totW = 0;
          if (!onArm && u && doc.skins[0]) {
            const grp = doc.skins[0].slots.find((g) => g.slot === u.slotIndex);
            const ent = grp?.entries.find((e) => e.attachment.type === 'mesh' && e.attachment.vertices.weighted && attachmentPath(doc, e.key, e.attachment) === rn);
            if (ent && ent.attachment.type === 'mesh' && ent.attachment.vertices.weighted) {
              for (const pv of ent.attachment.vertices.perVertex) {
                for (const [bi, , , w] of pv) {
                  totW += w;
                  if (isDesc(doc, bi, cb.lUpperArm) || isDesc(doc, bi, cb.lForearm) || isDesc(doc, bi, cb.rUpperArm) || isDesc(doc, bi, cb.rForearm)) armW += w;
                }
              }
            }
          }
          assert.ok(onArm || (totW > 0 && armW / totW >= 0.2), `${key}: off-arm ${role.anatomyRole} ${rn} on bone ${b} (${lbl})`);
        }
        if (role.anatomyRole === 'collar' && ny !== undefined) {
          assert.ok(ny < 0.62, `${key}: collar ${rn} too low at ny=${ny.toFixed(2)}`);
        }
        if (/EARRING/u.test(lbl) && cb.head !== undefined && !isDesc(doc, b, cb.head) && ny !== undefined) {
          assert.ok(ny <= 0.48, `${key}: earring ${rn} off-head at ny=${ny.toFixed(2)}`);
        }
        if (/^l_(?:sleeve|forearm|upper_arm|hand|thigh|shin|foot)$/u.test(role.anatomyRole)) {
          assert.ok(!/^R\s/u.test(lbl), `${key}: ${rn} role=${role.anatomyRole} flipped to ${lbl}`);
        }
        if (/^r_(?:sleeve|forearm|upper_arm|hand|thigh|shin|foot)$/u.test(role.anatomyRole)) {
          assert.ok(!/^L\s/u.test(lbl), `${key}: ${rn} role=${role.anatomyRole} flipped to ${lbl}`);
        }
      }
      return { prof, labels, chains };
    };

    const retainedKeys = new Set([
      '6019甄姬', '6028吕布', '6018董卓', '6020貂蝉', '6013孙尚香', '501魔神诸葛亮',
      '217双刀兵', '主角2', '233华佗', '230蔡瑁', '6011郭嘉', '6003吕玲绮', '6016贾诩',
    ]);
    const results = new Map();
    for (const tpl of readDistCatalog().templates) {
      const loaded = loadDistTemplate(tpl.templateId);
      const cleanTpl = { ...tpl, custom: undefined };
      const doc = readSkel(loaded.readBytes(loaded.runtime.skeletonPath));
      const freshProf = buildTemplateRigProfile({ template: cleanTpl, doc });
      const res = verifyRigInvariants(tpl.templateId, cleanTpl, doc, freshProf);
      if (retainedKeys.has(tpl.templateId)) results.set(tpl.templateId, res);
    }
    for (const { template, doc } of iterUploadedTemplates()) {
      const cleanTpl = { ...template, custom: { ...template.custom, rigProfile: undefined, labels: undefined } };
      const savedProfile = template.custom?.rigProfile ?? null;
      const freshProf = buildTemplateRigProfile({ template: cleanTpl, doc });
      const res = verifyRigInvariants(template.templateKey, cleanTpl, doc, freshProf);
      if (retainedKeys.has(template.templateKey)) results.set(template.templateKey, res);
      if (savedProfile) {
        verifyRigInvariants(`${template.templateKey}[saved]`, cleanTpl, doc, savedProfile);
      }
    }

    // Targeted regression checks for previously broken templates:
    const zhenji = results.get('6019甄姬');
    assert.ok(zhenji);
    assert.equal(zhenji.prof.coreBones.head, 6, '6019甄姬 head bone is bone4(6), not tou4(21)');
    assert.equal(zhenji.prof.coreBones.lForearm, 11, '6019甄姬 lForearm is bone9(11), not pelvis zuoxiaobi6(70)');
    assert.equal(zhenji.labels.get('00z_23'), 'FRONT HEM');
    assert.equal(zhenji.labels.get('00z_25'), 'R SLEEVE');
    assert.equal(zhenji.labels.get('00z_28'), 'BK SKIRT');
    assert.equal(zhenji.labels.get('00z_29'), 'R SKIRT');
    assert.equal(zhenji.labels.get('00z_30'), 'BELT');
    assert.equal(zhenji.labels.get('00z_31'), 'TORSO');
    assert.equal(zhenji.labels.get('00z_45'), 'L SLEEVE');
    assert.equal(zhenji.labels.get('00z_48'), 'INNER HEM');
    assert.equal(zhenji.labels.get('00z_49'), 'L SKIRT');
    const zjChains = new Set(zhenji.chains.map((c) => c.regionName));
    for (const r of ['00z_23', '00z_25', '00z_28', '00z_29', '00z_45', '00z_48', '00z_49']) {
      assert.ok(zjChains.has(r), `6019甄姬 calibrated cloth chains must include ${r}`);
    }

    assert.equal(results.get('6028吕布')?.prof.coreBones.head, 44, '6028吕布 head bone is tou(44), not tou2(140)');
    assert.equal(results.get('6018董卓')?.prof.coreBones.rUpperArm, 20, '6018董卓 rUpperArm is bone33(20), not leaf dz_youdabi_3(51)');
    assert.equal(results.get('6018董卓')?.labels.get('a_xiuzidi'), 'BK SKIRT');
    assert.equal(results.get('6018董卓')?.labels.get('dz_huzi'), 'HEAD');
    assert.equal(results.get('6020貂蝉')?.labels.get('youxiu3'), 'R RIBBON');
    assert.equal(results.get('6013孙尚香')?.labels.get('bu1'), 'R UP-ARM');
    assert.equal(results.get('6013孙尚香')?.labels.get('xiabizhedang'), 'L FINGERS');
    assert.equal(results.get('501魔神诸葛亮')?.labels.get('z_jiao1'), 'R LEG');
    assert.equal(results.get('501魔神诸葛亮')?.labels.get('z_jiao2'), 'L LEG');
    assert.equal(results.get('217双刀兵')?.prof.coreBones.lHand, 13);
    assert.equal(results.get('217双刀兵')?.labels.get('jianjia1'), 'R SHLDR 1');
    assert.equal(results.get('主角2')?.labels.get('aa1'), 'ORNAMENT 1');
    assert.equal(results.get('主角2')?.labels.get('aa2'), 'ORNAMENT 2');

    if (results.has('233华佗')) {
      const cb = results.get('233华佗').prof.coreBones;
      assert.deepEqual([cb.lUpperArm, cb.lForearm, cb.lHand], [35, 37, 39], '233华佗 IK left arm chain');
    }
    if (results.has('230蔡瑁')) {
      const r = results.get('230蔡瑁');
      assert.deepEqual([r.prof.coreBones.rUpperArm, r.prof.coreBones.rForearm, r.prof.coreBones.rHand], [14, 15, 28]);
      assert.equal(r.labels.get('nan32_2'), 'L HAND');
      assert.equal(r.labels.get('nan6_1'), 'R HAND');
    }
    if (results.has('6011郭嘉')) {
      assert.equal(results.get('6011郭嘉').labels.get('00z_44'), 'TORSO');
    }
    if (results.has('6003吕玲绮')) {
      assert.equal(results.get('6003吕玲绮').labels.get('shangyi'), 'TORSO');
    }
    if (results.has('6016贾诩')) {
      assert.equal(results.get('6016贾诩').labels.get('zuojiao'), 'L FOOT');
      assert.equal(results.get('6016贾诩').labels.get('youjiao'), 'R FOOT');
    }

    // Batch-imported high-part-count template regressions (`570玉藻前天狩`, `312孙茹`, `25003水镜管家皮肤`, `511何进`).
    const tamamo = loadUploadedTemplateByKey('570玉藻前天狩');
    if (tamamo) {
      const cal = calibrateTemplateDraft({ ...tamamo.template, custom: { ...tamamo.template.custom, rigProfile: undefined, labels: undefined } }, tamamo.doc);
      assert.equal(cal.rigProfile.partRoles.z_tou?.kind, 'head', '570 z_tou is primary HEAD');
      assert.equal(cal.rigProfile.partRoles.z_shenti?.label, 'TORSO', '570 z_shenti is canonical TORSO');
      for (const expr of ['z_wuguang', 'kaixing', 'shouji', 'siwang', 'c_biaoqing']) {
        assert.equal(cal.rigProfile.partRoles[expr]?.anatomyRole, 'face_swap', `570 ${expr} is face_swap, not TORSO`);
      }
      assert.equal(cal.rigProfile.partRoles.b_zuohoubai1?.anatomyRole, 'skirt', '570 b_zuohoubai1 back skirt is skirt, not FOOT');
      assert.notEqual(cal.rigProfile.partRoles.z_zuolingjian?.anatomyRole, 'r_foot', '570 z_zuolingjian is not FOOT');
      assert.notEqual(cal.rigProfile.partRoles.z_youlingjian?.anatomyRole, 'r_foot', '570 z_youlingjian is not FOOT');
    }
    const sunru = loadUploadedTemplateByKey('312孙茹');
    if (sunru) {
      const cal = calibrateTemplateDraft({ ...sunru.template, custom: { ...sunru.template.custom, rigProfile: undefined, labels: undefined } }, sunru.doc);
      assert.equal(cal.rigProfile.partRoles.zm_tou?.kind, 'head');
      for (const expr of ['zm_moren', 'zm_kaixing', 'zm_shouji', 'zm_siwang', 'zm_biyan', 'zm_banbiyan', 'zm_fennu']) {
        assert.equal(cal.rigProfile.partRoles[expr]?.anatomyRole, 'face_swap', `312 ${expr} is face_swap, not TORSO`);
      }
      assert.notEqual(cal.rigProfile.partRoles.ding22?.anatomyRole, 'r_foot', '312 oversized ding22 prop is not FOOT');
    }
    const shuijing = loadUploadedTemplateByKey('25003水镜管家皮肤');
    if (shuijing) {
      const cal = calibrateTemplateDraft({ ...shuijing.template, custom: { ...shuijing.template.custom, rigProfile: undefined, labels: undefined } }, shuijing.doc);
      const actHeads = Object.entries(cal.rigProfile.partRoles).filter(([, r]) => r.kind === 'head' && !r.isUnused && r.idleHint?.active);
      assert.equal(actHeads.length, 1, '25003 水镜管家 has 1 active HEAD, not 15');
      assert.equal(cal.rigProfile.partRoles.bq_daiji?.anatomyRole, 'face_swap', '25003 bq_daiji is face_swap');
    }
    const hejin = loadUploadedTemplateByKey('511何进');
    if (hejin) {
      const cal = calibrateTemplateDraft({ ...hejin.template, custom: { ...hejin.template.custom, rigProfile: undefined, labels: undefined } }, hejin.doc);
      assert.equal(cal.rigProfile.partRoles.tou?.kind, 'head');
      assert.equal(cal.rigProfile.partRoles.lian?.anatomyRole, 'face_swap', '511 lian overlay is face_swap, not second HEAD');
    }
  },
});
