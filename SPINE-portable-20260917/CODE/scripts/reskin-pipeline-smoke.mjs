#!/usr/bin/env node
// Task 5: cutting repainted parts back out of a generated sheet, and the offline end-to-end run.
import assert from 'node:assert/strict';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { fakeRepaintSheet } from '../src/modules/reskin/core/fakeRepaint.ts';
import { cutRequest, finishReskin, prepareReskin, sheetSizes } from '../src/modules/reskin/core/pipeline.ts';
import { recoverParts } from '../src/modules/reskin/core/recover.ts';
import { FREE_MAX_SLOTS_PER_SHEET, FREE_MIN_SCALE } from '../src/modules/reskin/core/sheet.ts';
import { buildSlotLabels } from '../src/modules/reskin/core/slotLabels.ts';
import { firstGenerationSkippedWeapons, freePartsPreviewMap } from '../src/modules/reskin/requestPlan.ts';
import { loadDistTemplate, makeImage, pixelAt, runTests } from './reskin-test-lib.mjs';

const hexToRgb = (hex) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
function rotateHue([r, g, b], degrees) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const s = max ? d / max : 0, v = max / 255;
  h = (h * 60 + degrees) % 360;
  const f = (n) => { const k = (n + h / 60) % 6; return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255); };
  return [f(5), f(3), f(1)];
}

/** A stand-in reference picture carrying the colours the fake model will paint (originals rotated 120°). */
function recolouredReference(originals) {
  const images = [...originals.values()].filter(Boolean);
  const width = Math.max(...images.map((image) => image.width)), height = images.reduce((sum, image) => sum + image.height, 0);
  const out = makeImage(width, height);
  let top = 0;
  for (const image of images) {
    for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
      const from = (y * image.width + x) * 4, to = ((top + y) * width + x) * 4;
      out.rgba.set([...rotateHue([image.rgba[from], image.rgba[from + 1], image.rgba[from + 2]], 120), image.rgba[from + 3]], to);
    }
    top += image.height;
  }
  return out;
}

function prepareFor(templateId) {
  const loaded = loadDistTemplate(templateId);
  const originals = loaded.loadOriginals();
  return { loaded, prepared: prepareReskin({ template: loaded.template, pagePma: loaded.loadPagePma(), originals, reference: recolouredReference(originals) }) };
}
const loaded = loadDistTemplate('205张让');
const prepare = () => prepareFor('205张让').prepared;

await runTests({
  testCutRequestMatchesFinish() {
    const prepared = prepare();
    const result = fakeRepaintSheet(prepared.sheetImages[0], prepared.sheets[0].backgroundColor);
    const cut = cutRequest(prepared.sheets[0], result, prepared.originals);
    const done = finishReskin(prepared, [result]);
    assert.equal(cut.aspectMismatch, false);
    assert.deepEqual(cut.parts, done.parts);
    const square = makeImage(1024, 1024, () => [0, 0, 0, 255]);
    assert.equal(cutRequest(prepared.sheets[0], square, prepared.originals).aspectMismatch, true);
  },
  testFakeRepaintDegrees() {
    const prepared = prepare();
    const sheet = prepared.sheetImages[0], background = prepared.sheets[0].backgroundColor;
    const a = fakeRepaintSheet(sheet, background, 120), b = fakeRepaintSheet(sheet, background, 180);
    const slot = prepared.sheets[0].slots[0];
    let painted = null;
    for (let y = slot.y; y < slot.y + slot.height && !painted; y += 1) for (let x = slot.x + 3; x < slot.x + slot.width; x += 1) {
      const source = pixelAt(sheet, x - 3, y + 2), bg = hexToRgb(background);
      if (Math.max(...source.slice(0, 3).map((value, channel) => Math.abs(value - bg[channel]))) > 80) { painted = [x, y]; break; }
    }
    assert.ok(painted, 'found a painted pixel');
    assert.notDeepEqual(pixelAt(a, ...painted), pixelAt(b, ...painted), 'painted pixels differ by rotation');
    assert.deepEqual(pixelAt(a, 0, 0), pixelAt(b, 0, 0), 'background pixel is the same');
  },
  testFakeRoundTrip() {
    const prepared = prepare();
    assert.equal(prepared.sheets.length, 1);
    const results = prepared.sheetImages.map((sheet, index) => fakeRepaintSheet(sheet, prepared.sheets[index].backgroundColor));
    const done = finishReskin(prepared, results);
    assert.equal(done.parts.length, 25);
    assert.deepEqual(done.warnings, []);
    const original = loaded.loadPagePma();
    assert.deepEqual([done.pagePma.width, done.pagePma.height], [original.width, original.height]);
    let errorSum = 0, errorCount = 0;
    for (const part of done.parts) {
      assert.ok(part.overlap >= 0.95, `${part.regionName} overlap ${part.overlap}`);
      assert.equal(part.suspect, false, part.regionName);
      assert.deepEqual([part.dx, part.dy], [3, -2], part.regionName);
      const source = prepared.originals.get(part.regionName);
      for (let index = 3; index < source.rgba.length; index += 4) assert.equal(part.image.rgba[index], source.rgba[index], `${part.regionName} alpha locked`);
      for (let index = 0; index < source.rgba.length; index += 4) {
        if (source.rgba[index + 3] !== 255) continue;
        const expected = rotateHue([source.rgba[index], source.rgba[index + 1], source.rgba[index + 2]], 120);
        for (let channel = 0; channel < 3; channel += 1) { errorSum += Math.abs(part.image.rgba[index + channel] - expected[channel]); errorCount += 1; }
      }
    }
    const meanError = errorSum / errorCount;
    assert.ok(meanError <= 16, `mean abs error ${meanError.toFixed(2)}`);
    for (const part of prepared.parts.filter((entry) => entry.lane === 'effect')) {
      const { x, y, packedWidth, packedHeight } = part.region;
      for (let row = y; row < y + packedHeight; row += 1) for (let column = x; column < x + packedWidth; column += 1) {
        assert.deepEqual(pixelAt(done.pagePma, column, row), pixelAt(original, column, row), `${part.regionName} untouched`);
      }
    }
    console.log(`round trip mean abs error ${meanError.toFixed(2)}`);
  },
  testBackgroundAvoidsNewColoursToo() {
    // 6028's red feathers rotated 120° turn green; the background must avoid them as well.
    const { prepared } = prepareFor('6028吕布');
    const results = prepared.sheetImages.map((sheet, index) => fakeRepaintSheet(sheet, prepared.sheets[index].backgroundColor));
    const done = finishReskin(prepared, results);
    for (const part of done.parts) {
      assert.deepEqual([part.dx, part.dy], [3, -2], part.regionName);
      assert.ok(part.overlap >= 0.9, `${part.regionName} overlap ${part.overlap}`);
    }
  },
  testBlankResult() {
    const prepared = prepare();
    const blank = makeImage(prepared.sheets[0].width, prepared.sheets[0].height, () => [...hexToRgb(prepared.sheets[0].backgroundColor), 255]);
    const done = finishReskin(prepared, [blank]);
    assert.equal(done.parts.length, 25);
    assert.ok(done.parts.every((part) => part.suspect), 'all parts suspect');
    assert.ok(done.warnings.includes('many-suspect'));
  },
  testWhiteResultIsFlagged() {
    // The model ignored the requested background and returned a plain white canvas.
    const prepared = prepare();
    const white = makeImage(prepared.sheets[0].width, prepared.sheets[0].height, () => [255, 255, 255, 255]);
    const done = finishReskin(prepared, [white]);
    assert.ok(done.parts.every((part) => part.suspect), `suspect ${done.parts.filter((part) => part.suspect).length}/${done.parts.length}`);
    assert.ok(done.warnings.includes('many-suspect'));
  },
  testFullBodyResultIsFlagged() {
    // The model painted one big full-body figure over the sheet instead of the pieces.
    const prepared = prepare();
    const { width, height, backgroundColor } = prepared.sheets[0];
    const bg = hexToRgb(backgroundColor);
    const figure = makeImage(width, height, (x, y) => {
      const nx = (x - width / 2) / (width * 0.32), ny = (y - height / 2) / (height * 0.46);
      return nx * nx + ny * ny <= 1 ? [40 + (x % 90), 30 + (y % 70), 60, 255] : [...bg, 255];
    });
    const done = finishReskin(prepared, [figure]);
    assert.ok(done.parts.every((part) => part.suspect), `suspect ${done.parts.filter((part) => part.suspect).length}/${done.parts.length}`);
    assert.ok(done.warnings.includes('many-suspect'));
  },
  testHeavilyShiftedSheetIsFlagged() {
    const prepared = prepare();
    const { width, height, backgroundColor } = prepared.sheets[0];
    const bg = hexToRgb(backgroundColor);
    const sheet = prepared.sheetImages[0];
    const shifted = makeImage(width, height, (x, y) => {
      const sx = x - 80, sy = y - 60;
      return sx >= 0 && sy >= 0 ? pixelAt(sheet, sx, sy) : [...bg, 255];
    });
    const done = finishReskin(prepared, [shifted]);
    assert.ok(done.parts.every((part) => part.suspect), `suspect ${done.parts.filter((part) => part.suspect).length}/${done.parts.length}`);
    assert.ok(done.warnings.includes('many-suspect'));
  },
  testAspectMismatch() {
    const prepared = prepare();
    const square = fakeRepaintSheet(makeImage(1024, 1024, () => [...hexToRgb(prepared.sheets[0].backgroundColor), 255]), prepared.sheets[0].backgroundColor);
    const done = finishReskin(prepared, [square]);
    assert.ok(done.warnings.includes('aspect-mismatch'));
    assert.equal(done.parts.length, 25);
  },
  testBackgroundLeftoversAreRemoved() {
    // The model painted the new character only in the left half of the old outline (e.g. no topknot)
    // and left the right half as sheet background, plus one small background hole inside.
    const part = makeImage(20, 20, () => [90, 90, 90, 255]);
    const plan = { sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: '#21d921', detailLossWarning: false, slots: [{ regionName: 'p', x: 60, y: 60, width: 20, height: 20 }] };
    const bg = hexToRgb(plan.backgroundColor), paint = [200, 40, 50];
    const result = makeImage(1536, 1024, (x, y) => {
      const lx = x - 60, ly = y - 60;
      if (lx < 0 || ly < 0 || lx >= 20 || ly >= 20) return [...bg, 255];
      if (lx >= 4 && lx <= 5 && ly >= 9 && ly <= 10) return [...bg, 255]; // hole inside the painted area
      return lx < 10 ? [...paint, 255] : [...bg, 255];
    });
    const [recovered] = recoverParts(plan, result, new Map([['p', part]]));
    for (let y = 0; y < 20; y += 1) for (let x = 0; x < 20; x += 1) {
      const [r, g, b, a] = pixelAt(recovered.image, x, y);
      const distance = Math.max(Math.abs(r - bg[0]), Math.abs(g - bg[1]), Math.abs(b - bg[2]));
      assert.ok(a === 0 || distance > 48, `pixel ${x},${y} shows background colour (alpha ${a})`);
    }
    assert.equal(pixelAt(recovered.image, 15, 10)[3], 0, 'unpainted area at the outline edge becomes transparent');
    assert.equal(pixelAt(recovered.image, 4, 9)[3], 255, 'a hole inside the painted area is filled, not cut out');
  },
  testEdgeColourUnmixed() {
    // Soft edges come back as paint blended with the sheet background; the green tint must be taken out.
    const blue = [30, 60, 200], ringAlpha = 96;
    const inside = (x, y) => x >= 2 && x < 10 && y >= 2 && y < 10;
    const part = makeImage(12, 12, (x, y) => (inside(x, y) ? [...blue, 255] : [...blue, ringAlpha]));
    const plan = { sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: '#21d921', detailLossWarning: false, slots: [{ regionName: 'p', x: 50, y: 50, width: 12, height: 12 }] };
    const bg = hexToRgb(plan.backgroundColor), a = ringAlpha / 255;
    const result = makeImage(1536, 1024, (x, y) => {
      const lx = x - 50, ly = y - 50;
      if (lx < 0 || ly < 0 || lx >= 12 || ly >= 12) return [...bg, 255];
      return inside(lx, ly) ? [...blue, 255] : [...blue.map((c, i) => Math.round(c * a + bg[i] * (1 - a))), 255];
    });
    const [recovered] = recoverParts(plan, result, new Map([['p', part]]));
    for (let y = 0; y < 12; y += 1) for (let x = 0; x < 12; x += 1) {
      if (inside(x, y)) continue;
      const [r, g, b] = pixelAt(recovered.image, x, y);
      const distance = Math.max(Math.abs(r - blue[0]), Math.abs(g - blue[1]), Math.abs(b - blue[2]));
      assert.ok(distance <= 24, `edge pixel ${x},${y} still tinted (${r},${g},${b})`);
    }
  },
  testOpaqueOutlineSpillRemoved() {
    // Opaque outline pixels that came back half-mixed with the green background take the inner colour,
    // while a genuinely different edge colour (gold trim) is kept.
    const dark = [20, 20, 20], gold = [200, 160, 40];
    const ring = (x, y) => x < 2 || y < 2 || x >= 14 || y >= 14;
    const part = makeImage(16, 16, () => [...dark, 255]);
    const plan = { sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: '#21d921', detailLossWarning: false, slots: [{ regionName: 'p', x: 50, y: 50, width: 16, height: 16 }] };
    const bg = hexToRgb(plan.backgroundColor);
    const result = makeImage(1536, 1024, (x, y) => {
      const lx = x - 50, ly = y - 50;
      if (lx < 0 || ly < 0 || lx >= 16 || ly >= 16) return [...bg, 255];
      if (ly === 0 && lx >= 6 && lx < 10) return [...gold, 255]; // trim painted on the edge
      return ring(lx, ly) ? [...dark.map((c, i) => Math.round((c + bg[i]) / 2)), 255] : [...dark, 255];
    });
    const [recovered] = recoverParts(plan, result, new Map([['p', part]]));
    const distance = (pixel, colour) => Math.max(...colour.map((c, i) => Math.abs(pixel[i] - c)));
    for (let y = 0; y < 16; y += 1) for (let x = 0; x < 16; x += 1) {
      if (!ring(x, y) || (y === 0 && x >= 6 && x < 10)) continue;
      assert.ok(distance(pixelAt(recovered.image, x, y), dark) <= 30, `outline ${x},${y} still tinted ${pixelAt(recovered.image, x, y)}`);
    }
    assert.ok(distance(pixelAt(recovered.image, 7, 0), gold) <= 10, `gold trim kept ${pixelAt(recovered.image, 7, 0)}`);
  },
  testThinStrandDespilled() {
    // A 2 px wide strand (no interior to borrow from) comes back dark green on a green sheet.
    const part = makeImage(2, 14, () => [25, 25, 25, 255]);
    const goldPart = makeImage(2, 14, () => [200, 160, 40, 255]);
    const plan = { sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: '#21d921', detailLossWarning: false, slots: [{ regionName: 'p', x: 50, y: 50, width: 2, height: 14 }, { regionName: 'g', x: 80, y: 50, width: 2, height: 14 }] };
    const bg = hexToRgb(plan.backgroundColor);
    const result = makeImage(1536, 1024, (x, y) => {
      if (y >= 50 && y < 64 && x >= 50 && x < 52) return [30, 95, 30, 255];
      if (y >= 50 && y < 64 && x >= 80 && x < 82) return [200, 160, 40, 255];
      return [...bg, 255];
    });
    const [strand, gold] = recoverParts(plan, result, new Map([['p', part], ['g', goldPart]]));
    for (let y = 0; y < 14; y += 1) for (let x = 0; x < 2; x += 1) {
      const [r, g, b] = pixelAt(strand.image, x, y);
      assert.ok(g <= Math.max(r, b) + 10, `strand ${x},${y} still green (${r},${g},${b})`);
      assert.deepEqual(pixelAt(gold.image, x, y).slice(0, 3), [200, 160, 40], 'non-background hue untouched');
    }
  },
  testSkipRegionsOmitsSlotsWhileKeepingOriginals() {
    const allSizes = sheetSizes(loaded.template);
    const skip = new Set(['fuchen1', 'fa2']);
    const trimmedSizes = sheetSizes(loaded.template, undefined, skip);
    assert.equal(trimmedSizes.length, allSizes.length - 2);
    assert.equal(trimmedSizes.some((s) => skip.has(s.regionName)), false);
    const prepared = prepareReskin({ template: loaded.template, pagePma: loaded.loadPagePma(), originals: loaded.loadOriginals(), skipRegions: skip });
    assert.equal(prepared.sheets.flatMap((s) => s.slots).some((slot) => skip.has(slot.regionName)), false, 'skipped slots omitted from planned sheets');
    assert.ok(prepared.originals.has('fuchen1') && prepared.originals.has('fa2'), 'skipped parts stay in prepared.originals');
  },
  testPrepareReskinFreeModeUsesSmartThresholdsAndBalancedSplits() {
    const diaochan = loadDistTemplate('6020貂蝉');
    const allParts = classifyParts(diaochan.template);
    const labels = buildSlotLabels(diaochan.template, allParts);
    const freeParts = freePartsPreviewMap(diaochan.template);
    const skipRegions = firstGenerationSkippedWeapons(diaochan.template, 'free', true);
    const splitSheets = prepareReskin({
      template: diaochan.template, pagePma: diaochan.loadPagePma(), originals: diaochan.loadOriginals(),
      heads: true, partMode: 'free', freeParts, skipRegions, labels,
    });
    const plannedSlotTotal = allParts.filter((p) => (p.lane === 'character' || p.lane === 'weapon') && !skipRegions.has(p.regionName)).length;
    const expectedCount = Math.ceil(plannedSlotTotal / FREE_MAX_SLOTS_PER_SHEET);
    assert.equal(splitSheets.sheets.length, expectedCount, `6020貂蝉 splits cleanly into ${expectedCount} spacious free sheets`);
    assert.ok(splitSheets.sheets.every((s) => !s.detailLossWarning && s.scale >= FREE_MIN_SCALE && s.slots.length <= FREE_MAX_SLOTS_PER_SHEET), 'spacious sheets stay above FREE_MIN_SCALE and <= FREE_MAX_SLOTS_PER_SHEET');

    // Explicit maxSlotsPerSheet override packs onto 1 sheet when resolution permits.
    const oneSheet = prepareReskin({
      template: diaochan.template, pagePma: diaochan.loadPagePma(), originals: diaochan.loadOriginals(),
      heads: true, partMode: 'free', freeParts, skipRegions, labels, maxSlotsPerSheet: 60,
    });
    assert.equal(oneSheet.sheets.length, 1, '6020貂蝉 fits on 1 free sheet when maxSlotsPerSheet=60');
    assert.equal(oneSheet.sheets[0].detailLossWarning, false);
    assert.ok(oneSheet.sheets[0].scale >= FREE_MIN_SCALE, `scale ${oneSheet.sheets[0].scale} >= ${FREE_MIN_SCALE}`);

    // Explicit minScale + maxSlotsPerSheet override splits into balanced sheets.
    const forcedTwo = prepareReskin({
      template: diaochan.template, pagePma: diaochan.loadPagePma(), originals: diaochan.loadOriginals(),
      heads: true, partMode: 'free', freeParts, skipRegions, labels, minScale: 1.5, maxSlotsPerSheet: 60,
    });
    assert.equal(forcedTwo.sheets.length, 2, 'high minScale splits into 2 sheets');
    assert.ok(Math.abs(forcedTwo.sheets[0].slots.length - forcedTwo.sheets[1].slots.length) <= 1, 'forced 2-sheet split balances slots within 1');
  },
  testEdgeBleed() {
    const red = [220, 20, 30];
    const part = makeImage(10, 10, (x, y) => (x >= 2 && x < 8 && y >= 2 && y < 8 ? [...red, 255] : [...red, 128]));
    const plan = { sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: '#00d9d9', detailLossWarning: false, slots: [{ regionName: 'p', x: 40, y: 40, width: 10, height: 10 }] };
    const bg = hexToRgb(plan.backgroundColor);
    const result = makeImage(1536, 1024, (x, y) => (x >= 42 && x < 48 && y >= 42 && y < 48 ? [...red, 255] : [...bg, 255]));
    const [recovered] = recoverParts(plan, result, new Map([['p', part]]));
    for (let index = 0; index < recovered.image.rgba.length; index += 4) {
      const alpha = recovered.image.rgba[index + 3];
      if (alpha < 1 || alpha > 254) continue;
      const distance = Math.max(...[0, 1, 2].map((channel) => Math.abs(recovered.image.rgba[index + channel] - red[channel])));
      assert.ok(distance <= 48, `edge pixel ${index / 4} still background-coloured (${distance})`);
    }
  },
});
