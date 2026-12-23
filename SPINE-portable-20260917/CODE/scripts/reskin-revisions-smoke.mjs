#!/usr/bin/env node
// Step-by-step confirmation: part versions, repaint planning, page composition, resume and legacy records.
import assert from 'node:assert/strict';
import { writePartIntoPage } from '../src/modules/reskin/core/atlasPage.ts';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { cloneImage } from '../src/modules/reskin/core/image.ts';
import {
  anchorPlan, beginRepaint, cancelScope, composePage, defaultPicks, hasCompletedGeneration, hueWordsIn, isLegacyRun, isSheetWaveGroup, latestCompletedSheetGroup, latestPose, latestSheetGroup, migrateLegacyRequests, nextSheetWaveGroup, normalizeRun,
  ORIGINAL_VERSION, pickRequest, planRepaint, poseDesignNote, recentlyRepainted, repaintPrompt, resumePlan, summarizeWarnings, undoRepaint, unsendUnfinished, versionsOf,
} from '../src/modules/reskin/core/revisions.ts';
import { planSheets } from '../src/modules/reskin/core/sheet.ts';
import * as revisions from '../src/modules/reskin/core/revisions.ts';
import { loadDistTemplate, makeImage, runTests } from './reskin-test-lib.mjs';

const plan = (regions, extra = {}) => ({
  sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: '#00ff00', detailLossWarning: false,
  slots: regions.map((regionName, index) => ({ regionName, x: 24 + index * 100, y: 24, width: 50, height: 50 })), ...extra,
});
let nextOperation = 1;
const request = (kind, group, regions, status, extra = {}) => ({
  kind, group, plan: plan(regions), note: '', operationId: status === 'pending' ? null : `op-${nextOperation++}`, finalPrompt: null,
  status, errorCode: null, suspects: [], aspectMismatch: false, ...extra,
});
const redrawn = (templateId) => classifyParts(loadDistTemplate(templateId).template).filter((part) => part.lane === 'character' || part.lane === 'weapon');
const sizesOf = (templateId) => redrawn(templateId).map((part) => ({ regionName: part.regionName, width: part.region.originalWidth, height: part.region.originalHeight, weapon: part.lane === 'weapon' }));
const hexToRgb = (hex) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
const hueOf = ([r, g, b]) => {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};
const hueDistance = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
const slotNames = (plans) => plans.flatMap((entry) => entry.slots.map((slot) => slot.regionName)).sort();

await runTests({
  testVersionsAndDefaultPicks() {
    const requests = [request('sheet', 0, ['fuchen1', 'head'], 'received'), request('repaint', 1, ['fuchen1'], 'received'), request('repaint', 2, ['fuchen1'], 'failed')];
    assert.equal(ORIGINAL_VERSION, -1);
    assert.deepEqual(versionsOf(requests, 'fuchen1'), [-1, 0, 1]);
    assert.deepEqual(versionsOf(requests, 'head'), [-1, 0]);
    assert.deepEqual(versionsOf(requests, 'nobody'), [-1]);
    assert.deepEqual(defaultPicks(requests), { fuchen1: 1, head: 0 });
  },
  testRepaintUndo() {
    const picks = { a: 0, b: 0, c: 0 };
    const last = beginRepaint(picks, ['a', 'b'], 1);
    assert.deepEqual(last, { group: 1, before: { a: 0, b: 0 } });
    const after = pickRequest(picks, 1, ['a', 'b']);
    assert.deepEqual(after, { a: 1, b: 1, c: 0 });
    assert.deepEqual(picks, { a: 0, b: 0, c: 0 }, 'pickRequest returns a copy');
    const requests = [request('sheet', 0, ['a', 'b', 'c'], 'received'), request('repaint', 1, ['a', 'b'], 'received')];
    assert.deepEqual(recentlyRepainted({ requests, picks: after, lastRepaint: last }).sort(), ['a', 'b']);
    assert.deepEqual(recentlyRepainted({ requests, picks: after, lastRepaint: null }), []);
    assert.deepEqual(undoRepaint(after, last), { a: 0, b: 0, c: 0 });
    assert.deepEqual(beginRepaint({}, ['x'], 3), { group: 3, before: { x: -1 } }, 'a part never picked counts as the original');
  },
  testPartialRepaintKeepsReceived() {
    const requests = [request('sheet', 0, ['a', 'b'], 'received'), request('repaint', 1, ['a'], 'received'), request('repaint', 1, ['b'], 'failed')];
    const start = { a: 0, b: 0 };
    const last = beginRepaint(start, ['a', 'b'], 1);
    const picks = pickRequest(start, 1, ['a']);
    assert.deepEqual(picks, { a: 1, b: 0 });
    assert.deepEqual(recentlyRepainted({ requests, picks, lastRepaint: last }), ['a']);
    assert.deepEqual(undoRepaint(picks, last), { a: 0, b: 0 });
  },
  testRepaintWeaponOnly() {
    const sizes = sizesOf('205张让');
    const first = planSheets(sizes, '#00ff00');
    const repaint = planRepaint({ sizes, selected: ['fuchen1'], avoidImages: [], note: '' });
    assert.equal(repaint.plans.length, 1);
    assert.deepEqual(slotNames(repaint.plans), ['fuchen1']);
    assert.ok(repaint.plans[0].scale > first[0].scale, `repaint scale ${repaint.plans[0].scale} vs ${first[0].scale}`);
    assert.equal(repaint.plans[0].backgroundColor, repaint.background);
  },
  testRepaintAcrossSheets() {
    const sizes = sizesOf('505魔神马超');
    const first = planSheets(sizes, '#00ff00');
    assert.equal(first.length, 2, '505魔神马超 has two sheets');
    const selected = [first[1].slots[0].regionName, first[1].slots[1].regionName, first[0].slots[0].regionName];
    const repaint = planRepaint({ sizes, selected, avoidImages: [], note: '' });
    assert.deepEqual(slotNames(repaint.plans), [...selected].sort());
    const anchor = anchorPlan(first, selected, '#123456');
    assert.equal(anchor.sheetIndex, 1, 'the sheet holding most selected parts');
    assert.equal(anchor.backgroundColor, '#123456');
    assert.deepEqual(anchor.slots.map((slot) => slot.regionName), first[1].slots.slice(2).map((slot) => slot.regionName));
    assert.equal(anchorPlan(first, [first[0].slots[0].regionName, first[1].slots[0].regionName], '#123456').sheetIndex, 0, 'ties go to the lower sheet');
  },
  testAnchorSkipsFullySelectedSheet() {
    // 「可能画错的」 can pick every part of one sheet; the other sheet still shows the style to match.
    const sheets = [plan(['a', 'b']), plan(['c', 'd', 'e'], { sheetIndex: 1 })];
    const anchor = anchorPlan(sheets, ['a', 'b', 'c'], '#123456');
    assert.ok(anchor, 'a sheet with parts left is used');
    assert.equal(anchor.sheetIndex, 1);
    assert.deepEqual(anchor.slots.map((slot) => slot.regionName), ['d', 'e']);
    assert.equal(anchorPlan(sheets, ['a', 'b', 'c', 'd', 'e'], '#123456'), null, 'every sheet fully selected → none');
  },
  testSelectAllHasNoAnchor() {
    const sizes = sizesOf('205张让');
    const first = planSheets(sizes, '#00ff00');
    assert.equal(anchorPlan(first, sizes.map((size) => size.regionName), '#123456'), null);
  },
  testNoteColourChangesBackground() {
    const sizes = sizesOf('205张让');
    const plain = planRepaint({ sizes, selected: ['fuchen1'], avoidImages: [], note: '' }).background;
    assert.ok(hueDistance(hueOf(hexToRgb(plain)), 120) < 10, `default background is green: ${plain}`);
    const green = planRepaint({ sizes, selected: ['fuchen1'], avoidImages: [], note: '拂尘改成绿色' }).background;
    assert.ok(hueDistance(hueOf(hexToRgb(green)), 120) >= 40, `asked for green, background ${green}`);
    assert.deepEqual(hueWordsIn('金色和蓝色'), [45, 220]);
    assert.deepEqual(hueWordsIn('棕色和橙色，红红的'), [0, 30]);
    assert.deepEqual(hueWordsIn('黑白灰'), []);
  },
  testRepaintPromptCopy() {
    assert.equal(repaintPrompt('保留银灰长发', '拂尘改成金色'), '保留银灰长发 这次只重画这几个部件，修改要求：拂尘改成金色');
    assert.equal(repaintPrompt('', '拂尘改成金色'), '这次只重画这几个部件，修改要求：拂尘改成金色');
    assert.equal(repaintPrompt('保留银灰长发', '  '), '保留银灰长发 这次只重画这几个部件，按原来的要求再画一次。');
    assert.equal(repaintPrompt(' ', ''), '这次只重画这几个部件，按原来的要求再画一次。');
  },
  testPoseDesignNoteFiltersWeaponClauses() {
    assert.equal(poseDesignNote('武器是剑，不是这个石块'), '');
    assert.equal(poseDesignNote('袖子更宽，手里拿的是毛笔'), '袖子更宽');
    assert.equal(poseDesignNote('头发改短，去掉胡子'), '头发改短，去掉胡子');
    assert.equal(poseDesignNote('把武器改成扇子；衣服偏红'), '衣服偏红');
    assert.equal(poseDesignNote('武器是剑，不是石块；袖子更宽'), '袖子更宽');
    assert.equal(poseDesignNote('长发飘逸，刀眉星目'), '长发飘逸，刀眉星目');
    assert.equal(poseDesignNote('sword instead of stone, wider sleeves'), 'wider sleeves');
    assert.equal(poseDesignNote('将第二张的武器：剑，给第一张就行，其他的都按第一张来'), '');
    assert.equal(poseDesignNote('表情改成微笑，其他的都按第一张来'), '表情改成微笑');
    assert.equal(poseDesignNote('keep claw hands, follow image 1 for the rest'), 'keep claw hands');
  },
  testComposePageKeepsUntouched() {
    const loaded = loadDistTemplate('205张让');
    const page = loaded.loadPagePma();
    const regions = new Map(redrawn('205张让').map((part) => [part.regionName, part.region]));
    const region = regions.get('fuchen1');
    const red = makeImage(region.originalWidth, region.originalHeight, () => [255, 0, 0, 255]);
    const out = composePage(page, regions, new Map([['fuchen1', red]]));
    const expected = cloneImage(page);
    writePartIntoPage(expected, region, red);
    assert.ok(Buffer.from(out.rgba).equals(Buffer.from(expected.rgba)), 'only fuchen1 changes, exactly as writePartIntoPage');
    assert.ok(!Buffer.from(out.rgba).equals(Buffer.from(page.rgba)), 'fuchen1 did change');
    assert.ok(Buffer.from(page.rgba).equals(Buffer.from(loaded.loadPagePma().rgba)), 'input page is not mutated');
    assert.ok(Buffer.from(composePage(page, regions, new Map()).rgba).equals(Buffer.from(page.rgba)), 'nothing chosen → template page');
  },
  testSummarizeWarnings() {
    const ok = { suspect: false, aspectMismatch: false };
    assert.deepEqual(summarizeWarnings([plan([], { detailLossWarning: true })], [ok]), ['detail-loss']);
    assert.deepEqual(summarizeWarnings([plan([])], [{ suspect: false, aspectMismatch: true }]), ['aspect-mismatch']);
    assert.deepEqual(summarizeWarnings([plan([])], [{ ...ok, suspect: true }, { ...ok, suspect: true }, ok]), ['many-suspect']);
    assert.deepEqual(summarizeWarnings([plan([])], [{ ...ok, suspect: true }, ok]), []);
  },
  testCancelScope() {
    assert.equal(cancelScope([request('sheet', 0, ['a'], 'received'), request('sheet', 0, ['b'], 'sent')]), 'run');
    assert.equal(cancelScope([request('sheet', 0, ['a'], 'pending')]), 'run');
    assert.equal(cancelScope([request('sheet', 0, ['a'], 'received'), request('repaint', 1, ['a'], 'sent')]), 'repaint');
  },
  testResumePlanAfterReload() {
    const requests = [request('sheet', 0, ['a'], 'received'), request('repaint', 1, ['a'], 'sent'), request('repaint', 1, ['b'], 'pending'), request('repaint', 1, ['c'], 'sent')];
    // Request 3 had its result stored just before the tab closed, so it only needs applying.
    assert.deepEqual(resumePlan(requests, (index) => index === 0 || index === 3), { apply: [3], receive: [1], unsentSheets: [], unsentRepaints: [2], unsentWeapons: [], unsentDesigns: [], unsentPoses: [], unsentExploded: [] });
    const sheets = [request('sheet', 0, ['a'], 'received'), request('sheet', 0, ['b'], 'pending')];
    assert.deepEqual(resumePlan(sheets, (index) => index === 0), { apply: [], receive: [], unsentSheets: [1], unsentRepaints: [], unsentWeapons: [], unsentDesigns: [], unsentPoses: [], unsentExploded: [] });
  },
  weaponVersionsAndDefaultPick() {
    const placement = { width: 10, height: 10, offsetX: 0, offsetY: 0 };
    const shaped = [request('sheet', 0, ['fuchen1', 'head'], 'received'), request('weapon', 0, ['fuchen1'], 'received', { weapon: { placement, touchesEdge: false } })];
    assert.deepEqual(versionsOf(shaped, 'fuchen1'), [-1, 0, 1]);
    assert.deepEqual(defaultPicks(shaped), { fuchen1: 1, head: 0 }, 'the new-shape weapon is picked');
    const empty = [request('sheet', 0, ['fuchen1', 'head'], 'received'), request('weapon', 0, ['fuchen1'], 'received', { weapon: null })];
    assert.deepEqual(versionsOf(empty, 'fuchen1'), [-1, 0], 'an empty cut-out is not a version');
    assert.deepEqual(defaultPicks(empty), { fuchen1: 0, head: 0 }, 'falls back to the sheet version');
    const failed = [request('sheet', 0, ['fuchen1', 'head'], 'received'), request('weapon', 0, ['fuchen1'], 'failed')];
    assert.deepEqual(defaultPicks(failed), { fuchen1: 0, head: 0 });
  },
  weaponInFirstGroupIsRunScope() {
    assert.equal(cancelScope([request('sheet', 0, ['a'], 'received'), request('weapon', 0, ['w'], 'sent')]), 'run');
    assert.equal(cancelScope([request('sheet', 0, ['a'], 'received'), request('weapon', 0, ['w'], 'failed'), request('repaint', 1, ['a'], 'sent')]), 'repaint', 'a failed first weapon does not widen later cancels');
    assert.equal(cancelScope([request('sheet', 0, ['a'], 'received'), request('weapon', 0, ['w'], 'received'), request('weapon', 1, ['w'], 'sent')]), 'repaint');
  },
  resumeListsUnsentWeapons() {
    const requests = [request('sheet', 0, ['a'], 'received'), request('weapon', 0, ['w'], 'pending'), request('weapon', 1, ['w'], 'sent'), request('weapon', 2, ['w'], 'pending')];
    assert.deepEqual(resumePlan(requests, (index) => index === 0), { apply: [], receive: [2], unsentSheets: [], unsentRepaints: [], unsentWeapons: [1, 3], unsentDesigns: [], unsentPoses: [], unsentExploded: [] });
  },
  designRequestsAreNotPartVersions() {
    const design = request('design', 0, [], 'received');
    const requests = [design, request('sheet', 0, ['a', 'b'], 'received'), request('weapon', 0, ['w'], 'received', { weapon: { placement: { width: 1, height: 1, offsetX: 0, offsetY: 0 }, touchesEdge: false } })];
    assert.deepEqual(versionsOf(requests, 'a'), [ORIGINAL_VERSION, 1]);
    assert.deepEqual(defaultPicks(requests), { a: 1, b: 1, w: 2 });
  },
  designInFlightIsRunScope() {
    assert.equal(cancelScope([request('design', 0, [], 'sent')]), 'run');
    assert.equal(cancelScope([request('design', 0, [], 'received'), request('sheet', 0, ['a'], 'received'), request('weapon', 0, ['w'], 'received')]), 'repaint');
  },
  resumeListsUnsentDesigns() {
    const planned = resumePlan([request('design', 0, [], 'pending')], () => false);
    assert.deepEqual(planned.unsentDesigns, [0]);
    assert.deepEqual(planned.unsentSheets, []);
  },
  poseBelongsToItsDesign() {
    assert.equal(typeof revisions.latestPose, 'function', 'latestPose exported');
    const requests = [request('design', 0, [], 'received'), request('pose', 0, [], 'received', { design: 0 }), request('design', 0, [], 'received'), request('pose', 0, [], 'failed', { design: 2 })];
    assert.equal(revisions.latestPose(requests, 0), 1, 'drawn from that design sheet');
    assert.equal(revisions.latestPose(requests, 2), null, 'another design sheet has no pose image yet');
    assert.deepEqual(defaultPicks([...requests, request('sheet', 0, ['a'], 'received')]), { a: 4 }, 'a pose image is not a part version');
  },
  cancellingAnEarlyStepKeepsWhatWasPaidFor() {
    assert.equal(cancelScope([request('design', 0, [], 'sent')]), 'run', 'nothing drawn yet');
    assert.equal(cancelScope([request('design', 0, [], 'received'), request('design', 0, [], 'sent')]), 'repaint', 'an earlier design sheet stays');
    assert.equal(cancelScope([request('design', 0, [], 'received'), request('pose', 0, [], 'sent', { design: 0 })]), 'repaint', 'the design sheet stays');
  },
  resumeListsUnsentPoses() {
    const planned = resumePlan([request('design', 0, [], 'received'), request('pose', 0, [], 'pending', { design: 0 })], () => true);
    assert.deepEqual(planned.unsentPoses, [1]); assert.deepEqual(planned.unsentSheets, []); assert.deepEqual(planned.unsentDesigns, []);
  },
  async fakePoseImageIsTheTemplateInOtherColoursAndWider() {
    const { planPoseRequest, fakePoseImage } = await import('../src/modules/reskin/core/poseImage.ts');
    const planned = planPoseRequest('#21d921');
    assert.deepEqual([planned.width, planned.height, planned.slots.length, planned.backgroundColor], [1024, 1024, 0, '#21d921']);
    // The template stands in the left half of its picture; the offline stand-in stands in the same place.
    const guide = makeImage(1024, 1024, (x, y) => (x >= 200 && x < 500 && y >= 100 && y < 900 ? [10, 10, 10, 255] : [0, 0, 0, 0]));
    const pose = fakePoseImage(guide, makeImage(100, 260, () => [200, 40, 40, 255]), '#21d921');
    assert.deepEqual([pose.width, pose.height], [1024, 1024]);
    const at = (x, y) => [...pose.rgba.subarray((y * 1024 + x) * 4, (y * 1024 + x) * 4 + 4)];
    const reddish = ([r, g, b, a]) => a === 255 && r > g + 30 && r > b + 30;
    assert.ok(reddish(at(350, 200)) && reddish(at(350, 800)), `the template in the character's colours: ${at(350, 200)}`);
    assert.deepEqual(at(900, 500), [0x21, 0xd9, 0x21, 255], 'background elsewhere, opaque');
    assert.ok(reddish(at(510, 600)) && reddish(at(190, 600)), 'the clothes are wider than the template');
    assert.deepEqual([at(510, 150), at(510, 880)], [[0x21, 0xd9, 0x21, 255], [0x21, 0xd9, 0x21, 255]], 'head and feet are not');
  },
  latestDesignSkipsFailed() {
    assert.equal(typeof revisions.latestDesign, 'function', 'latestDesign exported');
    assert.equal(revisions.latestDesign([request('design', 0, [], 'received'), request('design', 0, [], 'failed')]), 0);
    assert.equal(revisions.latestDesign([request('design', 0, [], 'failed')]), null);
  },
  async planDesignRequestIsLandscapeWithNoSlots() {
    const { planDesignRequest } = await import('../src/modules/reskin/core/designSheet.ts');
    const planned = planDesignRequest('#123456');
    assert.equal(planned.width, 1536); assert.equal(planned.height, 1024);
    assert.deepEqual(planned.slots, []); assert.equal(planned.backgroundColor, '#123456');
  },
  async fakeDesignSheetHasThreeViewsAndObject() {
    const { fakeDesignSheet } = await import('../src/modules/reskin/core/designSheet.ts');
    const background = [0x21, 0xd9, 0x21];
    const reference = makeImage(100, 200, () => [200, 40, 40, 255]), weapon = makeImage(40, 120, () => [90, 50, 30, 255]);
    const far = (image, x0, x1) => { let count = 0; for (let y = 0; y < image.height; y += 1) for (let x = x0; x < x1; x += 1) { const i = (y * image.width + x) * 4; if (Math.max(...[0, 1, 2].map((c) => Math.abs(image.rgba[i + c] - background[c]))) >= 48) count += 1; } return count; };
    const sheet = fakeDesignSheet(reference, weapon, '#21d921');
    assert.equal(sheet.width, 1536); assert.equal(sheet.height, 1024);
    for (const [from, to] of [[0, 384], [384, 768], [768, 1152], [1152, 1536]]) assert.ok(far(sheet, from, to) > 0, `something drawn in x ${from}–${to}`);
    const viewsOnly = fakeDesignSheet(reference, null, '#21d921');
    for (const [from, to] of [[0, 512], [512, 1024], [1024, 1536]]) assert.ok(far(viewsOnly, from, to) > 0, `three even views without weapon in x ${from}–${to}`);
  },
  croppedWeaponWarns() {
    const ok = { suspect: false, aspectMismatch: false };
    assert.deepEqual(summarizeWarnings([plan([])], [ok, { ...ok, touchesEdge: true }]), ['weapon-cropped']);
    assert.deepEqual(summarizeWarnings([plan([])], [ok, { ...ok, touchesEdge: false }]), []);
  },
  testNormalizeLegacyRun() {
    const legacy = {
      runId: 'r', createdAt: '2026-12-01T00:00:00.000Z', templateId: '205张让', templateVersion: 'v', userPrompt: '', status: 'done',
      operationIds: ['op1', 'op2'], finalPrompts: ['p1', 'p2'], sheetCount: 3, receivedSheets: 1, warnings: [], suspectRegions: [], errorCode: null, fake: false, remoteModelId: 'gpt-image-2',
    };
    const normal = normalizeRun(legacy);
    assert.deepEqual([normal.checkpoint, normal.requests, normal.picks, normal.lastRepaint], [null, [], {}, null]);
    assert.equal(normal.status, 'done');
    assert.equal(legacy.requests, undefined, 'input not mutated');
    assert.equal(isLegacyRun(normal), true);
    assert.equal(isLegacyRun(normalizeRun({ ...legacy, requests: [request('sheet', 0, ['a'], 'received')] })), false);
    const requests = migrateLegacyRequests(normal, [plan(['a']), plan(['b']), plan(['c'])]);
    // Sheets a legacy run already received come back as 'sent': their stored result still has to be cut
    // into part versions, which resumePlan's apply list does (a 'received' request is never cut again).
    assert.deepEqual(requests.map((entry) => [entry.kind, entry.group, entry.status, entry.operationId, entry.finalPrompt, entry.note]), [
      ['sheet', 0, 'sent', 'op1', 'p1', ''], ['sheet', 0, 'sent', 'op2', 'p2', ''], ['sheet', 0, 'pending', null, null, ''],
    ]);
    assert.deepEqual(resumePlan(requests, (index) => index === 0), { apply: [0], receive: [1], unsentSheets: [2], unsentRepaints: [], unsentWeapons: [], unsentDesigns: [], unsentPoses: [], unsentExploded: [] });
    assert.deepEqual(requests[2].plan.slots.map((slot) => slot.regionName), ['c']);
  },
  testMultiRoundSheetWaves() {
    const wave0 = [
      request('design', 0, [], 'received'),
      request('pose', 0, [], 'received', { design: 0 }),
      request('sheet', 0, ['a', 'b'], 'received'),
      request('weapon', 0, ['w'], 'failed'),
      request('repaint', 1, ['a'], 'received'),
    ];
    assert.equal(latestSheetGroup(wave0), 0);
    assert.equal(latestCompletedSheetGroup(wave0), 0);
    assert.equal(isSheetWaveGroup(wave0, 0), true);
    assert.equal(isSheetWaveGroup(wave0, 1), false);
    assert.equal(nextSheetWaveGroup(wave0), 2);
    assert.equal(hasCompletedGeneration({ requests: wave0, picks: { a: 4, b: 2 }, sheetCount: 1 }), true);
    assert.equal(hasCompletedGeneration({ requests: wave0, picks: {}, sheetCount: 1 }), false);

    // A cancelled abandoned draft wave does not disturb cancelScope for repaints.
    const withAbandonedDraft = [
      ...wave0,
      request('sheet', 2, ['a', 'b'], 'cancelled'),
      request('repaint', 3, ['b'], 'sent'),
    ];
    assert.equal(latestCompletedSheetGroup(withAbandonedDraft), 0);
    assert.equal(cancelScope(withAbandonedDraft), 'repaint');

    // A second sheet wave in flight has run scope and unsendUnfinished only touches wave 4, never wave 0's failed weapon.
    const wave4 = [
      ...wave0.map((item) => ({ ...item })),
      request('sheet', 4, ['a'], 'received'),
      request('sheet', 4, ['b'], 'failed'),
      request('weapon', 4, ['w'], 'sent'),
    ];
    assert.equal(latestSheetGroup(wave4), 4);
    assert.equal(latestCompletedSheetGroup(wave4), 0);
    assert.equal(cancelScope(wave4), 'run');
    const reset = unsendUnfinished(wave4);
    assert.deepEqual(reset, [6, 7], 'only unfinished requests in active wave 4 are reset');
    assert.equal(wave4[3].status, 'failed', 'wave 0 failed weapon stays untouched');
    assert.equal(wave4[6].status, 'pending');
    assert.equal(wave4[7].status, 'pending');

    // latestPose matches null/undefined design for pose-only runs.
    const poseOnly = [request('pose', 0, [], 'received')];
    assert.equal(latestPose(poseOnly, null), 0);
    assert.equal(latestPose(poseOnly, undefined), 0);
    assert.equal(latestPose(poseOnly, 0), null);
  },
});
