#!/usr/bin/env node
// Uploaded templates bring their own rules (template.custom). The shipped templates, whose rules were made by
// hand, are the measure: turned into uploaded ones with the same kinds they must be handled exactly alike,
// and the kinds guessed from names and bones must come close to the hand-made ones.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { classifyParts, idleAnimationOf, isTemplateReskinReady, presetOf } from '../src/modules/reskin/core/classify.ts';
import { canWiden, isHead, isOrnament } from '../src/modules/reskin/core/bodyParts.ts';
import { headGauge } from '../src/modules/reskin/core/headFit.ts';
import { guessIdleAnimation, guessPartKinds, laneOfKind, PART_KINDS, partKindsOf } from '../src/modules/reskin/core/partKinds.ts';
import { sheetSizes } from '../src/modules/reskin/core/pipeline.ts';
import { RESKIN_PRESETS } from '../src/modules/reskin/core/presets.generated.ts';
import { analyzeWeaponTarget } from '../src/modules/reskin/core/weaponSkeleton.ts';
import { reshapedWeaponOf } from '../src/modules/reskin/requestPlan.ts';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import { listDistTemplateIds, loadDistTemplate, runTests, templateAssetRoot } from './reskin-test-lib.mjs';

const skelOf = (template) => new Uint8Array(fs.readFileSync(path.join(templateAssetRoot, template.templateId, template.version, ...template.runtimeSets[0].skeletonPath.split('/'))));
const asCustom = (template, changes = {}) => ({
  ...structuredClone(template), templateId: 'custom-0123456789ab', templateKey: `9${template.templateId}`, version: 'sha256-custom',
  custom: {
    name: '新模板', code: '9', createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z',
    kinds: partKindsOf(template), idleAnimation: 'idle', faces: 'right', selfCheck: presetOf(template).selfCheck, weapon: presetOf(template).weapon, ...changes,
  },
});
const tests = {}, test = (name, run) => { tests[name] = run; };

test('kindsMatchTheHandMadeRules', () => {
  for (const id of listDistTemplateIds()) {
    const { template } = loadDistTemplate(id), kinds = partKindsOf(template);
    for (const part of classifyParts(template)) {
      const kind = kinds[part.regionName];
      assert.ok(PART_KINDS.includes(kind), `${id}/${part.regionName}: ${kind}`);
      assert.equal(laneOfKind(kind), part.lane, `${id}/${part.regionName}`);
      if (part.lane === 'character') {
        assert.equal(kind === 'head', isHead(id, part.regionName), `${id}/${part.regionName}`);
        assert.equal(kind === 'body', canWiden(id, part.regionName), `${id}/${part.regionName}`);
        assert.equal(kind === 'ornament', isOrnament(id, part.regionName), `${id}/${part.regionName}`);
      }
    }
  }
});

test('anUploadedTemplateIsHandledLikeAShippedOne', () => {
  for (const id of listDistTemplateIds()) {
    const { template } = loadDistTemplate(id), custom = asCustom(template);
    assert.deepEqual(classifyParts(custom), classifyParts(template), id);
    assert.equal(isTemplateReskinReady(custom), true, id);
    assert.equal(reshapedWeaponOf(custom), reshapedWeaponOf(template), id);
    assert.deepEqual(sheetSizes(custom), sheetSizes(template), id);
    for (const { regionName, lane } of classifyParts(template)) if (lane === 'character') {
      assert.equal(isHead(custom, regionName), isHead(template, regionName), `${id}/${regionName}`);
      assert.equal(isHead(template, regionName), isHead(id, regionName), `${id}/${regionName}`);
      assert.equal(canWiden(custom, regionName), canWiden(id, regionName), `${id}/${regionName}`);
      assert.equal(isOrnament(custom, regionName), isOrnament(id, regionName), `${id}/${regionName}`);
    }
    // The weapon is found again from the kinds alone.
    assert.deepEqual(analyzeWeaponTarget(custom, skelOf(template)), RESKIN_PRESETS[id].weapon, id);
  }
});

test('theUploaderDecidesNotThePartName', () => {
  const { template } = loadDistTemplate('205张让');
  const custom = asCustom(template, { kinds: { ...partKindsOf(template), tou: 'body', qun2: 'head', yshou: 'body', shen: 'mount', fuchen1: 'effect', fa2: 'body', fa21: 'limb' } });
  assert.deepEqual([isHead(custom, 'tou'), isHead(custom, 'qun2'), canWiden(custom, 'tou'), canWiden(custom, 'qun2'), canWiden(custom, 'yshou')], [false, true, true, false, true]);
  assert.deepEqual([isOrnament(custom, 'fa2'), isOrnament(custom, 'fa21'), isOrnament(template, 'fa2'), canWiden(custom, 'fa2'), canWiden(custom, 'fa21')], [false, false, true, true, false]);
  const lanes = new Map(classifyParts(custom).map((part) => [part.regionName, part.lane]));
  assert.deepEqual([lanes.get('shen'), lanes.get('fuchen1'), lanes.get('tou')], ['mount', 'effect', 'character']);
  // A part that is missing from the list is left alone rather than redrawn by mistake.
  const { tou: _tou, ...without } = partKindsOf(template);
  assert.equal(classifyParts(asCustom(template, { kinds: without })).find((part) => part.regionName === 'tou').lane, 'effect');
});

test('idleSelfCheckAndFacing', () => {
  const { template } = loadDistTemplate('205张让');
  assert.equal(idleAnimationOf(template), 'idle');
  assert.equal(idleAnimationOf(asCustom(template, { idleAnimation: 'fei' })), 'fei');
  assert.equal(isTemplateReskinReady(asCustom(template, { selfCheck: { ok: false, maxAlphaDelta: 9, maxRgbDelta: 9, failedRegions: ['tou'] } })), false);
  const doc = readSkel(skelOf(template)), original = loadDistTemplate('205张让').loadOriginals().get('tou');
  assert.ok(headGauge(asCustom(template), doc, 'tou', original));
  // The head is only lined up on templates that look right: its measures are theirs.
  assert.equal(headGauge(asCustom(template, { faces: 'other' }), doc, 'tou', original), null);
  assert.deepEqual(headGauge(template, doc, 'tou', original), headGauge('205张让', doc, 'tou', original));
});

test('guessedKindsAreCloseToTheHandMadeOnes', () => {
  let parts = 0, wrongLane = 0, wrongKind = 0;
  for (const id of listDistTemplateIds()) {
    const { template } = loadDistTemplate(id), right = partKindsOf(template), guess = guessPartKinds(template, readSkel(skelOf(template)));
    assert.deepEqual(Object.keys(guess).sort(), Object.keys(right).sort(), id);
    const missed = Object.keys(right).filter((name) => laneOfKind(right[name]) !== laneOfKind(guess[name]));
    parts += Object.keys(right).length; wrongLane += missed.length; wrongKind += Object.keys(right).filter((name) => right[name] !== guess[name]).length;
    assert.ok(Object.values(guess).includes('head'), `${id}: no head guessed`);
    assert.ok(missed.length <= 4, `${id}: ${missed}`);
  }
  console.log(`  guessed ${parts} parts: ${wrongLane} redrawn or kept by mistake, ${wrongKind} in another kind`);
  assert.ok(wrongLane <= 8 && wrongKind <= 31, `${wrongLane}/${wrongKind}`);
});

test('guessedIdleAnimation', () => {
  assert.equal(guessIdleAnimation(['attack', 'idle', 'idle1']), 'idle');
  assert.equal(guessIdleAnimation(['attack', 'Idle_loop', 'run']), 'Idle_loop');
  assert.equal(guessIdleAnimation(['attack', 'daiji', 'run']), 'daiji');
  assert.equal(guessIdleAnimation(['攻击', '待机']), '待机');
  assert.equal(guessIdleAnimation(['attack', 'stand']), 'stand');
  assert.equal(guessIdleAnimation(['attack', 'run']), 'attack');
});

await runTests(tests);
