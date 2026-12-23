#!/usr/bin/env node
// Task 2: writing parts back into a premultiplied atlas page, and the original-image self-check.
import assert from 'node:assert/strict';
import { extractOriginalPart, selfCheckTemplate, writePartIntoPage } from '../src/modules/reskin/core/atlasPage.ts';
import { listDistTemplateIds, loadDistTemplate, makeImage, pixelAt, runTests } from './reskin-test-lib.mjs';

const region = (fields) => ({ name: 'r', pageName: 'p.png', x: 0, y: 0, offsetX: 0, offsetY: 0, textureRotate: 0, ...fields });
const distinct = (width, height) => makeImage(width, height, (x, y) => [10 + x * 40 + y * 7, 20 + y * 50, 30 + x * 3, 255]);

await runTests({
  testRotationMapping() {
    const part = distinct(3, 2);
    const rotated = region({ textureRotate: 1, packedWidth: 2, packedHeight: 3, width: 3, height: 2, originalWidth: 3, originalHeight: 2 });
    const page = makeImage(2, 3);
    writePartIntoPage(page, rotated, part);
    // rotate:true is stored 90° counter-clockwise: packed(x, y) = trimmed(trimmedWidth - 1 - y, x)
    assert.deepEqual(pixelAt(page, 0, 0), pixelAt(part, 2, 0));
    assert.deepEqual(pixelAt(page, 1, 2), pixelAt(part, 0, 1));
    assert.deepEqual(extractOriginalPart(page, rotated), part);
  },
  testOffsetFromBottom() {
    const part = distinct(5, 5);
    const trimmed = region({ packedWidth: 3, packedHeight: 2, width: 3, height: 2, originalWidth: 5, originalHeight: 5, offsetX: 1, offsetY: 1 });
    const page = makeImage(3, 2);
    writePartIntoPage(page, trimmed, part);
    // top = originalHeight - offsetY - height = 5 - 1 - 2 = 2; left = offsetX = 1
    assert.deepEqual(pixelAt(page, 0, 0), pixelAt(part, 1, 2));
    assert.deepEqual(pixelAt(page, 2, 1), pixelAt(part, 3, 3));
    const back = extractOriginalPart(page, trimmed);
    assert.deepEqual([back.width, back.height], [5, 5]);
    assert.deepEqual(pixelAt(back, 0, 0), [0, 0, 0, 0], 'outside the trimmed area is transparent');
    assert.deepEqual(pixelAt(back, 3, 3), pixelAt(part, 3, 3));
  },
  testPremultiplyFormula() {
    const part = makeImage(1, 1, () => [200, 100, 50, 128]);
    const page = makeImage(1, 1, () => [9, 9, 9, 9]);
    writePartIntoPage(page, region({ packedWidth: 1, packedHeight: 1, width: 1, height: 1, originalWidth: 1, originalHeight: 1 }), part);
    assert.deepEqual(pixelAt(page, 0, 0), [100, 50, 25, 128]);
  },
  testWriteClearsPackedRect() {
    const part = makeImage(2, 2, (x) => (x === 0 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
    const page = makeImage(2, 2, () => [7, 7, 7, 7]);
    writePartIntoPage(page, region({ packedWidth: 2, packedHeight: 2, width: 2, height: 2, originalWidth: 2, originalHeight: 2 }), part);
    assert.deepEqual(pixelAt(page, 1, 0), [0, 0, 0, 0]);
  },
  testSelfCheckDetectsTamperedOriginal() {
    const loaded = loadDistTemplate('205张让');
    const originals = loaded.loadOriginals();
    const tou = loaded.runtime.parts.find((part) => part.regionName === 'tou');
    const tampered = { ...originals.get('tou'), rgba: new Uint8Array(originals.get('tou').rgba) };
    const center = ((tampered.height >> 1) * tampered.width + (tampered.width >> 1)) * 4;
    tampered.rgba[center] ^= 0xff; tampered.rgba[center + 3] = 255;
    const result = selfCheckTemplate(loaded.loadPagePma(), [{ region: tou.region, original: tampered }]);
    assert.equal(result.ok, false);
    assert.deepEqual(result.failedRegions, ['tou']);
  },
  testSelfCheckAllTemplates() {
    const required = new Set(['205张让', '217双刀兵', '6028吕布']);
    const rows = [];
    for (const templateId of listDistTemplateIds()) {
      const loaded = loadDistTemplate(templateId);
      const originals = loadOriginals(loaded);
      const result = selfCheckTemplate(loaded.loadPagePma(), loaded.runtime.parts.map((part) => ({ region: part.region, original: originals.get(part.regionName) })));
      rows.push({ templateId, ...result, failedRegions: result.failedRegions.slice(0, 5) });
      if (required.has(templateId)) {
        assert.equal(result.ok, true, `${templateId} self-check`);
        assert.ok(result.maxAlphaDelta <= 1, `${templateId} alpha delta ${result.maxAlphaDelta}`);
        assert.ok(result.maxRgbDelta <= 2, `${templateId} rgb delta ${result.maxRgbDelta}`);
      }
    }
    console.table(rows);
  },
});

function loadOriginals(loaded) { return loaded.loadOriginals(); }
