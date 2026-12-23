#!/usr/bin/env node
// 上传替换: fitting the user's own picture into a part's box (core/uploadPart.ts), and how an uploaded request sits among the others.
import assert from 'node:assert/strict';
import { fitUpload } from '../src/modules/reskin/core/uploadPart.ts';
import { cancelScope, resumePlan, versionsOf } from '../src/modules/reskin/core/revisions.ts';
import { scalePlacementAboutGrip, weaponFitter } from '../src/modules/reskin/core/weaponImage.ts';
import { makeImage, runTests } from './reskin-test-lib.mjs';

const RED = [220, 30, 30, 255], GREEN = [30, 200, 40, 255], CLEAR = [0, 0, 0, 0];
const alphaAt = (image, x, y) => image.rgba[(y * image.width + x) * 4 + 3];
const rgbAt = (image, x, y) => [...image.rgba.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];
const opaque = (width, height) => makeImage(width, height, () => [0, 0, 0, 255]);
/** Opaque where x < 20, empty elsewhere: a part whose outline is its left half. */
const leftHalf = () => makeImage(40, 40, (x) => (x < 20 ? [0, 0, 0, 255] : CLEAR));
const box = (width, height) => ({ width, height });

await runTests({
  testSameAspectIsResized() {
    const picture = makeImage(100, 50, (x, y) => (x < 10 && y < 10 ? CLEAR : RED));
    const { image, detail, notes } = fitUpload({ picture, box: box(50, 25), outline: opaque(50, 25), current: opaque(50, 25) });
    assert.deepEqual([image.width, image.height], [50, 25]);
    assert.deepEqual([detail.width, detail.height], [100, 50]);
    assert.deepEqual([...detail.rgba], [...picture.rgba], 'the detail is the picture as it came');
    assert.deepEqual(notes, []);
    assert.deepEqual(rgbAt(image, 40, 20), [220, 30, 30]);
    assert.equal(alphaAt(image, 40, 20), 255);
  },
  testOtherAspectIsContained() {
    const picture = makeImage(100, 100, (x, y) => (x === 0 && y === 0 ? CLEAR : RED));
    const { image, detail, notes } = fitUpload({ picture, box: box(50, 25), outline: opaque(50, 25), current: opaque(50, 25) });
    assert.deepEqual(notes, ['aspect']);
    assert.deepEqual([detail.width, detail.height], [200, 100], 'the box aspect, at the picture own resolution');
    assert.equal(alphaAt(detail, 49, 50), 0);
    assert.equal(alphaAt(detail, 100, 50), 255);
    assert.equal(alphaAt(detail, 150, 50), 0);
    assert.equal(alphaAt(image, 5, 12), 0);
    assert.deepEqual(rgbAt(image, 25, 12), [220, 30, 30]);
  },
  testOutlineCutsOutside() {
    const picture = makeImage(40, 40, (x, y) => (x === 0 && y === 0 ? CLEAR : GREEN));
    const { image, detail, notes } = fitUpload({ picture, box: box(40, 40), outline: leftHalf(), current: leftHalf() });
    assert.deepEqual(notes, ['cut']);
    assert.equal(alphaAt(image, 30, 10), 0);
    assert.equal(alphaAt(detail, 30, 10), 0, 'the detail is cut the same way');
    assert.equal(alphaAt(image, 10, 10), 255);
    assert.deepEqual(rgbAt(image, 10, 10), [30, 200, 40]);
  },
  testHolesStay() {
    const picture = makeImage(40, 40, (x, y) => (x >= 10 && x < 16 && y >= 10 && y < 16 ? CLEAR : GREEN));
    const { image, notes } = fitUpload({ picture, box: box(40, 40), outline: opaque(40, 40), current: opaque(40, 40) });
    assert.equal(alphaAt(image, 12, 12), 0);
    assert.deepEqual(notes, []);
  },
  testOpaqueTakesTheOutline() {
    const { image, notes } = fitUpload({ picture: makeImage(40, 40, () => GREEN), box: box(40, 40), outline: leftHalf(), current: leftHalf() });
    assert.deepEqual(notes, ['opaque'], 'said once, as having no transparency, not also as cut');
    assert.equal(alphaAt(image, 30, 10), 0);
    assert.equal(alphaAt(image, 10, 10), 255);
  },
  testOpaqueHeadTakesTheCurrentOutline() {
    const current = makeImage(40, 40, (x, y) => (x >= 10 && x < 30 && y >= 10 && y < 30 ? [9, 9, 9, 255] : CLEAR));
    const { image, detail, notes } = fitUpload({ picture: makeImage(80, 80, () => GREEN), box: box(40, 40), outline: null, current });
    assert.deepEqual(notes, ['opaque']);
    assert.equal(alphaAt(image, 5, 5), 0);
    assert.equal(alphaAt(image, 20, 20), 255);
    assert.deepEqual(rgbAt(image, 20, 20), [30, 200, 40], 'the colours are the upload\'s');
    assert.equal(alphaAt(detail, 10, 10), 0);
    assert.equal(alphaAt(detail, 40, 40), 255);
  },
  testOwnOutlineIsKept() {
    const picture = makeImage(40, 40, (x) => (x >= 30 ? CLEAR : GREEN));
    const { image, notes } = fitUpload({ picture, box: box(40, 40), outline: null, current: opaque(40, 40) });
    assert.equal(alphaAt(image, 35, 5), 0);
    assert.equal(alphaAt(image, 5, 5), 255);
    assert.deepEqual(notes, []);
  },
  testSmallPictureIsNoted() {
    const corner = (width, height) => makeImage(width, height, (x, y) => (x === 0 && y === 0 ? CLEAR : GREEN));
    assert.ok(fitUpload({ picture: corner(20, 10), box: box(100, 50), outline: null, current: opaque(100, 50) }).notes.includes('small'));
    assert.ok(!fitUpload({ picture: corner(90, 45), box: box(100, 50), outline: null, current: opaque(100, 50) }).notes.includes('small'));
  },
  testEmptyIsRefused() {
    assert.throws(() => fitUpload({ picture: makeImage(30, 30), box: box(30, 30), outline: opaque(30, 30), current: opaque(30, 30) }), /RESKIN_UPLOAD_EMPTY/);
  },
  testAllOutsideIsRefused() {
    const picture = makeImage(40, 40, (x) => (x >= 25 ? GREEN : CLEAR));
    assert.throws(() => fitUpload({ picture, box: box(40, 40), outline: leftHalf(), current: leftHalf() }), /RESKIN_UPLOAD_OUTSIDE/);
  },
  testUploadsAreNeverResumedOrCancelled() {
    const plan = (regions) => ({ sheetIndex: 0, width: 100, height: 100, scale: 1, backgroundColor: '#00ff00', detailLossWarning: false, slots: regions.map((regionName) => ({ regionName, x: 0, y: 0, width: 10, height: 10 })) });
    const base = { note: '', finalPrompt: null, errorCode: null, suspects: [], aspectMismatch: false };
    const requests = [
      { ...base, kind: 'sheet', group: 0, plan: plan(['a', 'b']), operationId: 'op-1', status: 'received' },
      { ...base, kind: 'repaint', group: 1, plan: plan(['a']), operationId: null, status: 'received', uploaded: true },
    ];
    assert.deepEqual(resumePlan(requests, () => false), { apply: [], receive: [], unsentSheets: [], unsentRepaints: [], unsentWeapons: [], unsentDesigns: [], unsentPoses: [], unsentExploded: [] });
    assert.equal(cancelScope(requests), 'repaint');
    assert.deepEqual(versionsOf(requests, 'a'), [-1, 0, 1]);
  },
  testDetailIsBounded() {
    // A square photo for a thin staff: kept at most 4.5 times the box, the most anything reads from it.
    const square = makeImage(400, 400, (x, y) => (x === 0 && y === 0 ? CLEAR : GREEN));
    const thin = fitUpload({ picture: square, box: box(10, 100), outline: null, current: opaque(10, 100) });
    assert.ok(Math.max(thin.detail.width, thin.detail.height) <= 450, `contained: ${thin.detail.width}×${thin.detail.height}`);
    assert.ok(Math.abs(thin.detail.width / thin.detail.height - 0.1) < 0.02, `in the box's proportions: ${thin.detail.width}×${thin.detail.height}`);
    assert.deepEqual([thin.image.width, thin.image.height], [10, 100]);
    const large = fitUpload({ picture: makeImage(1000, 1000, (x, y) => (x === 0 && y === 0 ? CLEAR : GREEN)), box: box(50, 50), outline: null, current: opaque(50, 50) });
    assert.deepEqual([large.detail.width, large.detail.height], [225, 225], 'same proportions, still bounded');
  },
  testSmallCountsTheOutputScale() {
    const picture = makeImage(50, 25, (x, y) => (x === 0 && y === 0 ? CLEAR : GREEN)), base = { picture, box: box(50, 25), outline: null, current: opaque(50, 25) };
    assert.ok(!fitUpload(base).notes.includes('small'), 'as large as the box');
    assert.ok(fitUpload({ ...base, scale: 2 }).notes.includes('small'), 'doubled in an output twice the template size');
    assert.ok(!fitUpload({ ...base, picture: makeImage(100, 50, (x, y) => (x === 0 && y === 0 ? CLEAR : GREEN)), scale: 2 }).notes.includes('small'));
  },
  testFittedWeaponIsNotMovedAgain() {
    const original = makeImage(20, 100, () => [90, 50, 30, 255]), image = makeImage(20, 40, () => [90, 50, 30, 255]);
    const placement = { width: 20, height: 40, offsetX: 0, offsetY: 30 }, grip = { x: 10, y: 50, dirX: 0, dirY: 1 };
    const fitted = weaponFitter({ original, image, placement, grip, bySpan: false, fitted: true });
    assert.deepEqual(fitted(100, 0).placement, placement);
    assert.deepEqual(fitted(200, 0).placement, scalePlacementAboutGrip(placement, { x: 10, y: 50 }, 2));
    assert.deepEqual(fitted(100, 30).turn, { degrees: 30, x: 10, y: 50 });
    const measured = weaponFitter({ original, image, placement, grip, bySpan: false });
    assert.notDeepEqual(measured(100, 0).placement, placement, 'without it the weapon is snapped and sized again');
  },
});
