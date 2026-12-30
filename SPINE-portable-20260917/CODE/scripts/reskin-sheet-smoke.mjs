#!/usr/bin/env node
// Task 4: laying the redrawn parts out on 1–3 parts sheets, and drawing a sheet.
import assert from 'node:assert/strict';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { resizeRgba } from '../src/modules/reskin/core/resample.ts';
import { FREE_MAX_SLOTS_PER_SHEET, FREE_MIN_SCALE, FREE_MIN_SHORT_SIDE, pickBackgroundColor, planSheets, renderSheet, SHEET_MIN_SCALE } from '../src/modules/reskin/core/sheet.ts';
import { freeSheetMaxCount } from '../src/modules/reskin/core/freePart.ts';
import { LABEL_BAND_PX } from '../src/modules/reskin/core/slotLabels.ts';
import { listDistTemplateIds, loadDistTemplate, makeImage, pixelAt, runTests } from './reskin-test-lib.mjs';

const redrawSizes = (templateId) => classifyParts(loadDistTemplate(templateId).template)
  .filter((part) => part.lane === 'character' || part.lane === 'weapon')
  .map((part) => ({ regionName: part.regionName, width: part.region.originalWidth, height: part.region.originalHeight, weapon: part.lane === 'weapon' }));
const hexToRgb = (hex) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
const hueOf = ([r, g, b]) => {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};

await runTests({
  testZhangRangFitsOneSheet() {
    const plans = planSheets(redrawSizes('205张让'), '#ff00ff');
    assert.equal(plans.length, 1);
    assert.ok(plans[0].scale >= 2.5, `scale ${plans[0].scale}`);
  },
  testLvBuWithoutHorseFitsOneSheet() {
    const plans = planSheets(redrawSizes('6028吕布'), '#ff00ff');
    assert.equal(plans.length, 1);
    assert.ok(plans[0].scale >= 1.0, `scale ${plans[0].scale}`);
  },
  testAllTemplatesLayoutRules() {
    const summary = [];
    for (const templateId of listDistTemplateIds()) {
      const sizes = redrawSizes(templateId);
      const plans = planSheets(sizes, '#00ff00');
      assert.ok(plans.length >= 1 && plans.length <= 3, `${templateId}: ${plans.length} sheets`);
      assert.deepEqual(plans.flatMap((plan) => plan.slots.map((slot) => slot.regionName)).sort(), sizes.map((size) => size.regionName).sort(), `${templateId}: every part placed once`);
      for (const plan of plans) {
        assert.ok([[1536, 1024], [1024, 1536]].some(([w, h]) => plan.width === w && plan.height === h), `${templateId}: canvas size`);
        if (plan.scale < 0.6 || plan.scale > 4) assert.equal(plan.detailLossWarning, true, `${templateId}: scale ${plan.scale}`);
        for (const slot of plan.slots) {
          const size = sizes.find((entry) => entry.regionName === slot.regionName);
          assert.equal(slot.width, Math.max(1, Math.round(size.width * plan.scale)), `${templateId}:${slot.regionName} width`);
          assert.equal(slot.height, Math.max(1, Math.round(size.height * plan.scale)), `${templateId}:${slot.regionName} height`);
          assert.ok(slot.x >= 0 && slot.y >= 0 && slot.x + slot.width <= plan.width && slot.y + slot.height <= plan.height, `${templateId}:${slot.regionName} inside`);
        }
        for (let i = 0; i < plan.slots.length; i += 1) for (let j = i + 1; j < plan.slots.length; j += 1) {
          const a = plan.slots[i], b = plan.slots[j];
          const gapX = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width));
          const gapY = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height));
          assert.ok(Math.max(gapX, gapY) >= 24, `${templateId}: ${a.regionName}/${b.regionName} gap`);
        }
      }
      const weapons = sizes.filter((size) => size.weapon).map((size) => size.regionName);
      if (plans.length > 1 && weapons.length) {
        assert.ok(
          plans.some((plan) => weapons.every((weapon) => plan.slots.some((slot) => slot.regionName === weapon))),
          `${templateId}: all weapon parts co-located on one sheet`,
        );
      }
      assert.equal(JSON.stringify(planSheets(sizes, '#00ff00')), JSON.stringify(plans), `${templateId}: deterministic`);
      summary.push({ templateId, sheets: plans.length, scales: plans.map((plan) => plan.scale).join(' / '), warning: plans.some((plan) => plan.detailLossWarning) });
    }
    console.table(summary);
  },
  testThinStrapDoesNotForceExtraSheets() {
    const parts = [
      ...Array.from({ length: 20 }, (_, index) => ({ regionName: `p${String(index).padStart(2, '0')}`, width: 120, height: 140 })),
      { regionName: 'strap', width: 24, height: 7 },
    ];
    const plans = planSheets(parts, '#00ff00');
    assert.equal(plans.length, 1);
    assert.equal(plans[0].detailLossWarning, false);
  },
  testSplitThresholdsHonorMinShortSideAndMinScale() {
    assert.equal(FREE_MIN_SHORT_SIDE, 24);
    assert.equal(FREE_MIN_SCALE, 0.75);
    assert.ok(FREE_MIN_SCALE > SHEET_MIN_SCALE);
    // 1. Explicit minShortSide splits when a tiny non-thin part falls below the requested floor.
    const smallPartSet = [
      ...Array.from({ length: 24 }, (_, index) => ({ regionName: `p${String(index).padStart(2, '0')}`, width: 160, height: 180 })),
      { regionName: 'foot', width: 40, height: 34 },
    ];
    const defaultPlans = planSheets(smallPartSet, '#00ff00', 5);
    const strictShortPlans = planSheets(smallPartSet, '#00ff00', 5, { minShortSide: 44 });
    assert.equal(defaultPlans.length, 1, 'default minShortSide=24 keeps 1 sheet');
    assert.ok(strictShortPlans.length >= 2, `minShortSide=44 splits dense sheet (got ${strictShortPlans.length})`);
    assert.ok(strictShortPlans.every((plan) => plan.scale > defaultPlans[0].scale), 'splitting raises scale per sheet');

    // 2. Truly cramped sheet (1-sheet scale between 0.6 and 0.75) stays 1 sheet at default minScale=0.6
    //    but splits cleanly under FREE_MIN_SCALE=0.75.
    const crampedSet = Array.from({ length: 42 }, (_, index) => ({
      regionName: `big${String(index).padStart(2, '0')}`, width: 220, height: 220,
    }));
    const tmplCramped = planSheets(crampedSet, '#00ff00', 5);
    const freeCramped = planSheets(crampedSet, '#00ff00', 5, { minShortSide: FREE_MIN_SHORT_SIDE, minScale: FREE_MIN_SCALE });
    assert.equal(tmplCramped.length, 1, `template minScale=${SHEET_MIN_SCALE} keeps 1 sheet (scale=${tmplCramped[0].scale})`);
    assert.ok(tmplCramped[0].scale >= SHEET_MIN_SCALE && tmplCramped[0].scale < FREE_MIN_SCALE, `1-sheet scale ${tmplCramped[0].scale} in [0.6, 0.75)`);
    assert.ok(freeCramped.length >= 2, `FREE_MIN_SCALE=${FREE_MIN_SCALE} splits cramped sheet (got ${freeCramped.length})`);
    assert.ok(freeCramped.every((plan) => plan.scale >= FREE_MIN_SCALE && !plan.detailLossWarning), 'split sheets satisfy FREE_MIN_SCALE');
  },
  testBalancedMultiSheetPartition() {
    // Mixed giant + small parts with label band: LPT balances slot counts and fill instead of 6 giant vs 36 small.
    const mixed = [
      ...Array.from({ length: 6 }, (_, i) => ({ regionName: `giant${i}`, width: 280, height: 260 })),
      ...Array.from({ length: 36 }, (_, i) => ({ regionName: `small${String(i).padStart(2, '0')}`, width: 54, height: 54 })),
    ];
    const labels = new Map(mixed.map((part) => [part.regionName, part.regionName.toUpperCase()]));
    const plans = planSheets(mixed, '#00ff00', 5, { labels, labelBand: LABEL_BAND_PX, minScale: 1.35 });
    assert.equal(plans.length, 2, `expected 2 balanced sheets, got ${plans.length}`);
    const counts = plans.map((plan) => plan.slots.length);
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 4, `balanced slot counts across sheets (got ${counts.join(' / ')})`);
    const fills = plans.map((plan) => plan.slots.reduce((sum, s) => sum + s.width * s.height, 0) / (plan.width * plan.height));
    assert.ok(fills.every((f) => f >= 0.45), `both sheets well-filled (${fills.map((f) => f.toFixed(3)).join(' / ')})`);
    assert.ok(Math.max(...fills) - Math.min(...fills) <= 0.12, `fill spread small (${fills.map((f) => f.toFixed(3)).join(' / ')})`);
    // Determinism regardless of input order.
    const reversed = planSheets([...mixed].reverse(), '#00ff00', 5, { labels, labelBand: LABEL_BAND_PX, minScale: 1.35 });
    assert.equal(JSON.stringify(reversed), JSON.stringify(plans), 'LPT partition is deterministic regardless of input order');

    // Multi-weapon co-location: all weapon parts stay together on one balanced sheet when split.
    const withWeapons = [
      ...Array.from({ length: 3 }, (_, i) => ({ regionName: `wpn${i}`, width: 180, height: 120, weapon: true })),
      ...Array.from({ length: 24 }, (_, i) => ({ regionName: `body${String(i).padStart(2, '0')}`, width: 140, height: 150 })),
    ];
    const wpnPlans = planSheets(withWeapons, '#00ff00', 5, { minScale: 1.7 });
    assert.ok(wpnPlans.length >= 2, `weapon test splits (got ${wpnPlans.length})`);
    assert.ok(
      wpnPlans.some((plan) => ['wpn0', 'wpn1', 'wpn2'].every((wpn) => plan.slots.some((slot) => slot.regionName === wpn))),
      'all 3 weapon parts co-located on one sheet',
    );
    const wpnCounts = wpnPlans.map((plan) => plan.slots.length);
    assert.ok(Math.max(...wpnCounts) - Math.min(...wpnCounts) <= 4, `multi-weapon split stays balanced (${wpnCounts.join('/')})`);

    // Real multi-sheet templates stay balanced with zero warnings instead of dumping few giant parts on Sheet 1 and dozens on Sheet 2.
    const diaochanForced = planSheets(redrawSizes('6020貂蝉'), '#00ff00', 5, { minScale: 2.3 });
    assert.equal(diaochanForced.length, 2, `6020貂蝉 forced 2-sheet split (got ${diaochanForced.length})`);
    assert.ok(Math.abs(diaochanForced[0].slots.length - diaochanForced[1].slots.length) <= 4, `6020貂蝉 2-sheet slots balanced (${diaochanForced.map((p) => p.slots.length).join('/')})`);
    assert.ok(diaochanForced.every((p) => p.scale >= 2.5), `6020貂蝉 2-sheet scales high (${diaochanForced.map((p) => p.scale).join('/')})`);
    const hero2 = planSheets(redrawSizes('主角2'), '#00ff00');
    assert.equal(hero2.length, 3);
    assert.ok(hero2.every((p) => !p.detailLossWarning && p.scale >= 2.0), `主角2 template scales >= 2.0 (${hero2.map((p) => p.scale).join('/')})`);
    const hero2Counts = hero2.map((p) => p.slots.length);
    assert.ok(Math.max(...hero2Counts) - Math.min(...hero2Counts) <= 4, `主角2 template slots balanced (${hero2Counts.join('/')})`);
    const machao = planSheets(redrawSizes('505魔神马超'), '#00ff00');
    assert.equal(machao.length, 2, '505魔神马超 stays on 2 sheets (tiny parts avoid scale-capped staff sheet)');
    assert.ok(machao.every((p) => !p.detailLossWarning), '505魔神马超 has no detailLossWarning');
  },
  testBackgroundAvoidsPartHue() {
    const green = makeImage(8, 8, () => [30, 200, 40, 255]);
    const hue = hueOf(hexToRgb(pickBackgroundColor([green])));
    const distance = Math.min(Math.abs(hue - 120), 360 - Math.abs(hue - 120));
    assert.ok(distance >= 60, `background hue ${hue}`);
  },
  testBackgroundAvoidsNoteHues() {
    const hueDistance = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
    const plain = pickBackgroundColor([]);
    assert.ok(hueDistance(hueOf(hexToRgb(plain)), 120) < 10, `default is green, got ${plain}`);
    const avoided = pickBackgroundColor([], [120]);
    assert.notEqual(avoided, plain);
    assert.ok(hueDistance(hueOf(hexToRgb(avoided)), 120) >= 40, avoided);
    const gold = pickBackgroundColor([], [45]);
    assert.ok(hueDistance(hueOf(hexToRgb(gold)), 45) >= 40, gold);
    assert.equal(pickBackgroundColor([], [0, 60, 120, 180, 240, 300]), plain, 'all excluded → avoid list ignored');
  },
  testRenderSheet() {
    const part = makeImage(4, 4, (x) => (x < 2 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
    const plan = { sheetIndex: 0, width: 1536, height: 1024, scale: 2, backgroundColor: '#00ff00', detailLossWarning: false, slots: [{ regionName: 'p', x: 30, y: 40, width: 8, height: 8 }] };
    const sheet = renderSheet(plan, new Map([['p', part]]));
    assert.deepEqual([sheet.width, sheet.height], [1536, 1024]);
    assert.deepEqual(pixelAt(sheet, 0, 0), [0, 255, 0, 255], 'outside slots is background');
    assert.deepEqual(pixelAt(sheet, 37, 44), [0, 255, 0, 255], 'transparent pixels inside a slot show background');
    assert.deepEqual(pixelAt(sheet, 31, 44), [255, 0, 0, 255], 'opaque part pixels are drawn');
  },
  testResizeKeepsFlatColour() {
    const flat = makeImage(10, 6, () => [12, 34, 56, 255]);
    for (const [w, h] of [[25, 15], [4, 3], [10, 6]]) {
      const out = resizeRgba(flat, w, h);
      assert.deepEqual([out.width, out.height], [w, h]);
      for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) assert.deepEqual(pixelAt(out, x, y), [12, 34, 56, 255]);
    }
  },
  testBackdropImmunePickBackgroundColorAndSlotCap() {
    // Opaque cyan backdrop on >=64x64 reference image must be skipped so a purple character still gets green (~120°), not magenta (~300°)!
    const cyanBackdropRef = makeImage(128, 128, (x, y) => (
      x >= 44 && x < 84 && y >= 32 && y < 96 ? [90, 60, 175, 255] : [32, 216, 216, 255]
    ));
    const hueDistance = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
    const bgCyanRef = hueOf(hexToRgb(pickBackgroundColor([cyanBackdropRef])));
    assert.ok(hueDistance(bgCyanRef, 120) < 15, `expected green bg ignoring cyan border, got hue ${bgCyanRef}`);

    // Studio gray border with indigo character also picks non-neutral green cleanly.
    const grayBackdropRef = makeImage(128, 128, (x, y) => (
      x >= 44 && x < 84 && y >= 32 && y < 96 ? [50, 75, 190, 255] : [128, 128, 128, 255]
    ));
    const bgGrayRef = hueOf(hexToRgb(pickBackgroundColor([grayBackdropRef])));
    assert.ok(hueDistance(bgGrayRef, 120) < 15, `expected green bg ignoring gray border, got hue ${bgGrayRef}`);

    // maxSlotsPerSheet splits 22 uniform parts cleanly into 2 sheets (11/11), while 16 stays 1 sheet.
    const makeParts = (n) => Array.from({ length: n }, (_, i) => ({ regionName: `part_${String(i).padStart(2, '0')}`, width: 100, height: 80 }));
    const sixteen = planSheets(makeParts(16), '#00ff00', 5, { maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET, minScale: FREE_MIN_SCALE, minShortSide: FREE_MIN_SHORT_SIDE });
    assert.equal(sixteen.length, 1);
    const twentyTwo = planSheets(makeParts(22), '#00ff00', 5, { maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET, minScale: FREE_MIN_SCALE, minShortSide: FREE_MIN_SHORT_SIDE });
    assert.equal(twentyTwo.length, 2);
    assert.deepEqual(twentyTwo.map((p) => p.slots.length).sort((a, b) => a - b), [11, 11]);

    // Dynamic freeSheetMaxCount scales cleanly beyond 5 sheets for dense 100-182 part rigs while staying <= 16 slots/sheet.
    assert.equal(freeSheetMaxCount(40), 5);
    assert.equal(freeSheetMaxCount(80), 5);
    assert.equal(freeSheetMaxCount(107), 7);
    assert.equal(freeSheetMaxCount(182), 12);
    const dense107 = planSheets(makeParts(107), '#2121d9', freeSheetMaxCount(107), {
      maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET,
      minScale: FREE_MIN_SCALE,
      minShortSide: FREE_MIN_SHORT_SIDE,
      labelBand: LABEL_BAND_PX,
      labels: new Map(makeParts(107).map((p) => [p.regionName, 'PART'])),
    });
    assert.equal(dense107.length, 7);
    assert.ok(dense107.every((p) => p.slots.length <= FREE_MAX_SLOTS_PER_SHEET), `every dense sheet stays <= ${FREE_MAX_SLOTS_PER_SHEET} slots`);

    // Inter-row slack distribution widens vertical label separation without shrinking scale when labelBand > 0.
    const twoRows = planSheets(makeParts(8), '#2121d9', 5, {
      maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET,
      minScale: FREE_MIN_SCALE,
      minShortSide: FREE_MIN_SHORT_SIDE,
      labelBand: LABEL_BAND_PX,
      labels: new Map(makeParts(8).map((p) => [p.regionName, 'PART'])),
    });
    assert.equal(twoRows.length, 1);
    const ys = [...new Set(twoRows[0].slots.map((s) => s.y))].sort((a, b) => a - b);
    if (ys.length >= 2) {
      const row0Bottom = Math.max(...twoRows[0].slots.filter((s) => s.y === ys[0]).map((s) => s.y + s.height));
      assert.ok(ys[1] - row0Bottom > 24 + LABEL_BAND_PX, 'unused vertical slack widens inter-row gap above next row label');
    }
  },
});
