#!/usr/bin/env node
// 成品清晰度: parts keep the detail the model drew (at 1K, and more at 2K), and the output with twice the template's pixels
// shows the same character in the same place — on all 17 shipped templates.
import assert from 'node:assert/strict';
import { listDistTemplateIds, loadDistTemplate, makeImage, runTests } from './reskin-test-lib.mjs';
import { extractOriginalPart, parseAtlasRegionRotate } from '../src/modules/reskin/core/atlasPage.ts';
import { parseAtlasText } from '../src/modules/reskin/core/atlasWrite.ts';
import { cloneImage, createImage, parseHexColor, readRect, writeRect } from '../src/modules/reskin/core/image.ts';
import { cutRequest, drawnHeadOf, prepareReskin, sheetPictures } from '../src/modules/reskin/core/pipeline.ts';
import { resizeRgba } from '../src/modules/reskin/core/resample.ts';
import { composePage } from '../src/modules/reskin/core/revisions.ts';
import { buildShapedOutput } from '../src/modules/reskin/core/shapedOutput.ts';
import { matchResult, renderSheet } from '../src/modules/reskin/core/sheet.ts';
import { canBeSharp, enlargeOutline, scaleAtlas, sharpBase, sharpenOutput, SHARP_MAX_SIDE, SHARP_SCALE } from '../src/modules/reskin/core/sharpOutput.ts';
import { extractWeapon, fakeRepaintWeapon, planWeaponCanvas } from '../src/modules/reskin/core/weaponImage.ts';

const cache = new Map();
function loaded(id) {
  if (!cache.has(id)) {
    const entry = loadDistTemplate(id), page = entry.loadPagePma();
    cache.set(id, { ...entry, page, atlasText: new TextDecoder().decode(entry.readBytes(entry.runtime.atlasPath)), prepared: prepareReskin({ template: entry.template, pagePma: page, originals: entry.loadOriginals() }) });
  }
  return cache.get(id);
}
/** A region of an atlas text, as the page functions want it. */
function regionsIn(atlasText) {
  const regions = new Map();
  for (const page of parseAtlasText(atlasText).pages) for (const region of page.regions) {
    const numbers = (key) => region.lines.find((line) => line.trim().startsWith(`${key}:`)).split(':')[1].split(',').map(Number), [width, height] = numbers('size'), [originalWidth, originalHeight] = numbers('orig'), [offsetX, offsetY] = numbers('offset');
    regions.set(region.name, { name: region.name, x: region.x, y: region.y, packedWidth: region.packedWidth, packedHeight: region.packedHeight, width, height, originalWidth, originalHeight, offsetX, offsetY, textureRotate: parseAtlasRegionRotate(region.lines) });
  }
  return regions;
}
const sharp = (entry, page = entry.page, pictures = new Map(), atlasText = entry.atlasText) => sharpenOutput({ atlasText, pages: [page], base: sharpBase(entry.atlasText, [entry.page]), pictures });
/** How far apart two pictures are, as seen (premultiplied), 0–255 on average over the pixels either shows. */
function difference(a, b) {
  let sum = 0, count = 0;
  for (let at = 0; at < a.rgba.length; at += 4) {
    if (!a.rgba[at + 3] && !b.rgba[at + 3]) continue;
    count += 1;
    for (let channel = 0; channel < 4; channel += 1) { const of = (image) => (channel === 3 ? image.rgba[at + 3] : image.rgba[at + channel] * image.rgba[at + 3] / 255); sum += Math.abs(of(a) - of(b)) / 4; }
  }
  return count ? sum / count : 0;
}
/** Fine lines all over the picture that are `period` template pixels apart: gone at the template's size, there at twice that. */
function lined(sheet, plan, scaleOfSheet, period) {
  const out = cloneImage(sheet), [br, bg, bb] = parseHexColor(plan.backgroundColor);
  for (let y = 0; y < out.height; y += 1) for (let x = 0; x < out.width; x += 1) {
    const at = (y * out.width + x) * 4;
    if (Math.max(Math.abs(out.rgba[at] - br), Math.abs(out.rgba[at + 1] - bg), Math.abs(out.rgba[at + 2] - bb)) <= 60) continue;
    const light = 128 + 100 * Math.sin(2 * Math.PI * x / (period * scaleOfSheet));
    out.rgba.set([light, light, light], at);
  }
  return out;
}
/** The contrast of those lines inside a part, away from its rim. */
function contrast(image, margin) {
  let sum = 0, squares = 0, count = 0;
  const solid = (x, y) => x >= 0 && y >= 0 && x < image.width && y < image.height && image.rgba[(y * image.width + x) * 4 + 3] === 255;
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
    if (!solid(x, y) || !solid(x - margin, y) || !solid(x + margin, y) || !solid(x, y - margin) || !solid(x, y + margin)) continue;
    const value = image.rgba[(y * image.width + x) * 4]; sum += value; squares += value * value; count += 1;
  }
  return count > 50 ? Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2)) : null;
}
/** How strongly a part shows lines that are `period` of its pixels apart, over its solid stretches. */
function strength(image, period) {
  let sum = 0, count = 0;
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width;) {
    let end = x;
    while (end < image.width && image.rgba[(y * image.width + end) * 4 + 3] === 255) end += 1;
    const from = x + 4, length = Math.floor((end - x - 8) / period) * period;
    if (length >= 4 * period) {
      let a = 0, b = 0;
      for (let at = 0; at < length; at += 1) { const value = image.rgba[(y * image.width + from + at) * 4]; a += value * Math.cos(2 * Math.PI * at / period); b += value * Math.sin(2 * Math.PI * at / period); }
      sum += 2 * Math.hypot(a, b) / length; count += 1;
    }
    x = end + 1;
  }
  return count ? sum / count : null;
}
const largeOriginals = (originals) => new Map([...originals].map(([name, image]) => [name, enlargeOutline(image, SHARP_SCALE)]));
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

await runTests({
  everyShippedTemplateCanBeSharp() {
    for (const id of listDistTemplateIds()) {
      const { page } = loaded(id);
      assert.ok(canBeSharp([page]), `${id}: ${page.width}x${page.height}`);
    }
    assert.equal(canBeSharp([{ width: 2049, height: 100 }]), false);
    assert.equal(canBeSharp([{ width: 2048, height: 2048 }, { width: 100, height: 3000 }]), false);
  },
  scaledAtlasKeepsItsOtherLines() {
    const doc = parseAtlasText('\np.png\nsize: 100,60\nformat: RGBA8888\nfilter: Linear,Linear\nrepeat: none\na/b-1\n  rotate: true\n  xy: 3, 5\n  size: 7, 9\n  split: 1, 2, 3, 4\n  orig: 8, 11\n  offset: 1, 2\n  index: -1\n');
    const [page] = scaleAtlas(doc, 2).pages;
    assert.deepEqual(page.headerLines, ['size: 200,120', 'format: RGBA8888', 'filter: Linear,Linear', 'repeat: none']);
    assert.equal(page.regions[0].name, 'a/b-1');
    assert.deepEqual(page.regions[0].lines, ['  rotate: true', '  xy: 6, 10', '  size: 14, 18', '  split: 2, 4, 6, 8', '  orig: 16, 22', '  offset: 2, 4', '  index: -1']);
    assert.deepEqual([page.regions[0].x, page.regions[0].y, page.regions[0].packedWidth, page.regions[0].packedHeight], [6, 10, 18, 14]);
  },
  unchangedPartsLookTheSame() {
    for (const id of listDistTemplateIds()) {
      const entry = loaded(id), { atlasText, pagesPma } = sharp(entry), image = pagesPma[0].image, before = regionsIn(entry.atlasText), after = regionsIn(atlasText);
      assert.deepEqual([image.width, image.height], [entry.page.width * 2, entry.page.height * 2]);
      assert.ok(image.width <= SHARP_MAX_SIDE && image.height <= SHARP_MAX_SIDE);
      assert.deepEqual([...after.keys()], [...before.keys()]);
      for (const [name, region] of after) {
        assert.ok(region.x >= 0 && region.y >= 0 && region.x + region.packedWidth <= image.width && region.y + region.packedHeight <= image.height, `${id}:${name} on the page`);
        const old = extractOriginalPart(entry.page, before.get(name)), back = resizeRgba(extractOriginalPart(image, region), old.width, old.height), off = difference(old, back);
        // Enlarged and made small again a picture is a little softer, and the thinnest ones most; it must not have moved.
        assert.ok(off < 25, `${id}:${name} ${off.toFixed(1)}`);
        if (off > 4) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) assert.ok(difference(readRect(old, dx, dy, old.width, old.height), back) > off, `${id}:${name} moved`);
      }
    }
  },
  newPartsLandWhereTheAtlasSays() {
    for (const id of ['205张让', '6020貂蝉', '505魔神马超']) {
      const entry = loaded(id), regions = regionsIn(entry.atlasText), names = [...entry.prepared.originals.keys()], pictures = new Map();
      for (const name of names) {
        const region = regions.get(name);
        pictures.set(name, makeImage(region.originalWidth * 2, region.originalHeight * 2, (x, y) => [(x * 7) % 256, (y * 5) % 256, 80, 255]));
      }
      const { atlasText, pagesPma } = sharp(entry, entry.page, pictures), after = regionsIn(atlasText);
      let turned = 0, trimmed = 0;
      for (const name of names) {
        const region = after.get(name), shown = extractOriginalPart(pagesPma[0].image, region), wanted = pictures.get(name);
        if (region.textureRotate) turned += 1;
        if (region.width !== region.originalWidth || region.height !== region.originalHeight) trimmed += 1;
        const top = region.originalHeight - region.offsetY - region.height;
        for (let y = top; y < top + region.height; y += 3) for (let x = region.offsetX; x < region.offsetX + region.width; x += 3) {
          const at = (y * shown.width + x) * 4;
          assert.deepEqual([...shown.rgba.subarray(at, at + 4)], [...wanted.rgba.subarray(at, at + 4)], `${id}:${name} at ${x},${y}`);
        }
      }
      assert.ok(turned + trimmed > 0, `${id} has turned or trimmed parts`);
    }
  },
  partsKeepTheDetailOfA1KResult() {
    const { prepared } = loaded('205张让'), [plan] = prepared.sheets, result = lined(renderSheet(plan, sheetPictures(prepared)), plan, plan.scale, 1.5);
    const at = (originals, margin) => mean(cutRequest(plan, result, originals).parts.map((part) => contrast(part.image, margin)).filter((value) => value !== null));
    const small = at(prepared.originals, 3), large = at(largeOriginals(prepared.originals), 6);
    assert.ok(small < 20 && large > 40, `lines 1.5 template pixels apart: ${small.toFixed(1)} at the template's size, ${large.toFixed(1)} at twice that`);
  },
  a2KResultIsCutFromItsOwnPixels() {
    // This template's parts are only 1.2 times as large as it has them on a 1K sheet: twice its size needs a 2K picture.
    const { prepared } = loaded('主角1'), [plan] = prepared.sheets, k = 1.625, large = matchResult(plan, createImage(plan.width * k, plan.height * k)).plan;
    assert.deepEqual([large.width, large.height], [1664, 2496]);
    const of = (shown, scale) => mean(cutRequest(plan, lined(renderSheet(shown, sheetPictures(prepared)), plan, scale, 1.5), largeOriginals(prepared.originals)).parts.map((part) => strength(part.image, 3)).filter((value) => value !== null));
    const from1K = of(plan, plan.scale), from2K = of(large, plan.scale * k);
    assert.ok(from2K > 50 && from2K > 1.6 * from1K, `1K ${from1K.toFixed(1)}, 2K ${from2K.toFixed(1)}`);
  },
  largerResultsAreCutInTheSamePlaces() {
    for (const id of ['205张让', '6028吕布']) for (const [kx, ky] of [[1.625, 1.625], [2.28125, 2.28125], [1.6458, 1.6562]]) {
      const { prepared } = loaded(id), [plan] = prepared.sheets, pictures = sheetPictures(prepared), large = matchResult(plan, createImage(Math.round(plan.width * kx), Math.round(plan.height * ky))).plan;
      const small = cutRequest(plan, renderSheet(plan, pictures), prepared.originals), big = cutRequest(plan, renderSheet(large, pictures), prepared.originals);
      assert.equal(big.aspectMismatch, false);
      big.parts.forEach((part, index) => {
        assert.equal(part.suspect, false, `${id}:${part.regionName}`);
        assert.ok(difference(part.image, small.parts[index].image) < 12, `${id}:${part.regionName} ${kx}: ${difference(part.image, small.parts[index].image).toFixed(1)}`);
      });
    }
  },
  headsOfA2KResultAreLarger() {
    const entry = loaded('205张让'), prepared = prepareReskin({ template: entry.template, pagePma: entry.page, originals: entry.loadOriginals(), heads: true }), [plan] = prepared.sheets, [name] = prepared.heads.keys();
    const large = matchResult(plan, createImage(plan.width * 1.625, plan.height * 1.625)).plan, pictures = sheetPictures(prepared);
    const at = (shown) => drawnHeadOf(plan, renderSheet(shown, pictures), name, prepared.originals, prepared.pictures);
    assert.ok(Math.abs(at(large).width / at(plan).width - 1.625) < 0.01);
  },
  aWeaponOfALargerResultIsTheSameWeaponInFinerPixels() {
    const { prepared } = loaded('217双刀兵'), original = prepared.originals.get('wuqi'), plan = planWeaponCanvas('wuqi', original, '#d921d9'), result = fakeRepaintWeapon(plan, original);
    const normal = extractWeapon(plan, result, 99), large = extractWeapon(plan, resizeRgba(result, result.width * 1.625, result.height * 1.625), 99);
    for (const key of ['width', 'height', 'offsetX', 'offsetY']) assert.ok(Math.abs(normal.placement[key] - large.placement[key]) <= 1.5, `${key}: ${normal.placement[key]} / ${large.placement[key]}`);
    assert.ok(large.image.width > 1.5 * normal.image.width, `${normal.image.width} → ${large.image.width}`);
    assert.deepEqual([extractWeapon(plan, result).image.width, extractWeapon(plan, result).placement.width], [normal.placement.width, normal.placement.width], 'without a wish for detail: the template\'s size');
  },
  enlargedOutlinesStayCrispAndSeeThroughClothSeeThrough() {
    const disc = makeImage(40, 40, (x, y) => { const alpha = Math.max(0, Math.min(1, 14.5 - Math.hypot(x - 19.5, y - 19.5))); return [200, 30, 30, Math.round(alpha * 255)]; });
    const soft = (image) => { let count = 0; for (let at = 3; at < image.rgba.length; at += 4) if (image.rgba[at] > 8 && image.rgba[at] < 247) count += 1; return count; };
    const area = (image) => { let sum = 0; for (let at = 3; at < image.rgba.length; at += 4) sum += image.rgba[at] / 255; return sum; };
    const large = enlargeOutline(disc, 2), plain = resizeRgba(disc, 80, 80);
    assert.deepEqual([large.width, large.height], [80, 80]);
    assert.ok(soft(large) < 0.65 * soft(plain), `soft rim ${soft(plain)} → ${soft(large)}`);
    assert.ok(Math.abs(area(large) / area(disc) / 4 - 1) < 0.01, 'neither thicker nor thinner');
    const veil = makeImage(20, 20, (x) => [255, 255, 255, 60 + x * 5]);
    assert.deepEqual([...enlargeOutline(veil, 2).rgba], [...resizeRgba(veil, 40, 40).rgba]);
  },
  partsThatChangedShapeAreSharpToo() {
    const id = '205张让', entry = loaded(id), prepared = prepareReskin({ template: entry.template, pagePma: entry.page, originals: entry.loadOriginals(), heads: true }), [name] = prepared.heads.keys(), placement = prepared.heads.get(name);
    const original = prepared.templateOriginals.get(name), at = (scale) => makeImage(placement.width * scale, placement.height * scale, (x, y) => [Math.floor(x / scale) % 256, Math.floor(y / scale) % 256, 9, 255]);
    const output = buildShapedOutput({ skelBytes: entry.readBytes(entry.runtime.skeletonPath), atlasText: entry.atlasText, pagesPma: [composePage(entry.page, new Map(), new Map())], widened: [{ regionName: name, original, widened: { image: at(1), placement }, image: at(1) }] });
    const box = output.boxes.get(name), picture = createImage(box.width * 2, box.height * 2);
    writeRect(picture, at(2), (placement.offsetX - box.offsetX) * 2, (placement.offsetY - box.offsetY) * 2);
    const { atlasText, pagesPma } = sharpenOutput({ atlasText: output.atlasText, pages: output.pagesPma.map((page) => page.image), base: sharpBase(entry.atlasText, [entry.page]), pictures: new Map([[name, picture]]) });
    const region = regionsIn(atlasText).get(name), shown = extractOriginalPart(pagesPma[0].image, region), old = extractOriginalPart(output.pagesPma[0].image, regionsIn(output.atlasText).get(name));
    assert.deepEqual([shown.width, shown.height], [old.width * 2, old.height * 2]);
    for (let y = 0; y < old.height; y += 5) for (let x = 0; x < old.width; x += 5) assert.deepEqual([...shown.rgba.subarray((y * 2 * shown.width + x * 2) * 4, (y * 2 * shown.width + x * 2) * 4 + 4)], [...old.rgba.subarray((y * old.width + x) * 4, (y * old.width + x) * 4 + 4)]);
  },
});
