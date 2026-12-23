#!/usr/bin/env node
// Task 3: every region gets a lane (character / weapon / effect / mount), and only
// self-checked templates of the current version are offered for reskin.
import assert from 'node:assert/strict';
import { classifyParts, isTemplateReskinReady } from '../src/modules/reskin/core/classify.ts';
import { overrideLane, prefixLane } from '../src/modules/reskin/core/presetOverrides.ts';
import { listDistTemplateIds, loadDistTemplate, runTests } from './reskin-test-lib.mjs';

const lanesOf = (templateId) => {
  const { template } = loadDistTemplate(templateId);
  return new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
};
const named = (lanes, test) => [...lanes].filter(([name]) => test(name));

await runTests({
  testZhangRang() {
    const lanes = lanesOf('205张让');
    const redraw = [...lanes.values()].filter((lane) => lane === 'character' || lane === 'weapon');
    assert.equal(redraw.length, 25);
    assert.equal(lanes.get('fuchen1'), 'weapon');
    const birds = named(lanes, (name) => name.startsWith('niao/'));
    assert.equal(birds.length, 11);
    for (const [name, lane] of birds) assert.equal(lane, 'effect', name);
    for (const name of ['jian', 'jian1', 'jian2']) assert.equal(lanes.get(name), 'effect', name);
  },
  testLvBuMount() {
    const lanes = lanesOf('6028吕布');
    assert.equal(lanes.get('daizi_m'), 'mount');
    const horse = named(lanes, (name) => name.startsWith('00ma_'));
    assert.ok(horse.length > 0);
    for (const [name, lane] of horse) assert.equal(lane, 'mount', name);
  },
  testMainCharacterMounts() {
    for (const templateId of ['主角1', '主角2']) {
      const lanes = lanesOf(templateId);
      const horse = named(lanes, (name) => name.startsWith('ctm_'));
      assert.ok(horse.length > 0, templateId);
      for (const [name, lane] of horse) assert.equal(lane, 'mount', `${templateId}:${name}`);
      for (const [name, lane] of named(lanes, (name) => name.startsWith('tx/'))) assert.equal(lane, 'effect', `${templateId}:${name}`);
    }
  },
  testMaChao() {
    const lanes = lanesOf('505魔神马超');
    for (const [name, lane] of named(lanes, (name) => name.startsWith('eff/'))) assert.equal(lane, 'effect', name);
    for (const name of ['maan_m', 'mao1_m', 'weiba_m', 'tou_m', 'shenti_m']) assert.equal(lanes.get(name), 'mount', name);
  },
  testEveryRegionHasLaneAndAdditiveIsEffect() {
    const valid = new Set(['character', 'weapon', 'effect', 'mount']);
    for (const templateId of listDistTemplateIds()) {
      const { template } = loadDistTemplate(templateId);
      const parts = classifyParts(template);
      assert.equal(parts.length, template.runtimeSets[0].parts.length, templateId);
      for (const part of parts) {
        assert.ok(valid.has(part.lane), `${templateId}:${part.regionName}`);
        const source = template.runtimeSets[0].parts.find((entry) => entry.regionName === part.regionName);
        const additive = source.attachmentUses.some((use) => use.blendMode === 'additive');
        if (additive && overrideLane(templateId, part.regionName) === null && prefixLane(part.regionName) === null) assert.equal(part.lane, 'effect', `${templateId}:${part.regionName}`);
      }
    }
  },
  testOddRegionsDoNotBreakClassification() {
    const region = (name) => ({ name, pageName: 'p.png', x: 0, y: 0, packedWidth: 4, packedHeight: 4, width: 4, height: 4, originalWidth: 4, originalHeight: 4, offsetX: 0, offsetY: 0, textureRotate: 0 });
    const fake = {
      templateId: 'fake-template', templateKey: 'fake', version: 'sha256-x', originalDirectory: 'images', status: 'ready', issues: [],
      files: [{ relativePath: 'images/wrong.png', url: '', sha256: '', byteLength: 1, kind: 'original', width: 9, height: 9 }],
      runtimeSets: [{ runtimeSetId: 'r', skeletonPath: '', atlasPath: '', pages: [], animations: [], skins: [], status: 'ready', issues: [], parts: [
        { originalPartId: 'a', regionName: 'none', originalRelativePath: null, region: region('none'), attachmentUses: [] },
        { originalPartId: 'b', regionName: 'wrong', originalRelativePath: 'images/wrong.png', region: region('wrong'), attachmentUses: [] },
        { originalPartId: 'c', regionName: 'gone', originalRelativePath: 'images/gone.png', region: region('gone'), attachmentUses: [] },
      ] }],
    };
    const parts = classifyParts(fake);
    assert.deepEqual(parts.map((part) => [part.regionName, part.lane, part.originalRelativePath]), [
      ['none', 'character', null], ['wrong', 'character', null], ['gone', 'character', null],
    ]);
    assert.equal(isTemplateReskinReady(fake), false);
  },
  testReadyTemplates() {
    for (const templateId of ['205张让', '217双刀兵', '6028吕布']) {
      const { template } = loadDistTemplate(templateId);
      assert.equal(isTemplateReskinReady(template), true, templateId);
      assert.equal(isTemplateReskinReady({ ...template, version: 'sha256-changed' }), false, `${templateId} with another version`);
    }
  },
});
