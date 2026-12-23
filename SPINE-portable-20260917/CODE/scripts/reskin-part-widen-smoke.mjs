#!/usr/bin/env node
// Per-part mesh expansion after generation: placePartVersion (transparent vs edge-colour fill, scale 2, shrinking),
// and mixed 0% / 10% / 20% expansion on a real template with buildShapedOutput.
import assert from 'node:assert/strict';
import { loadDistTemplate, makeImage, runTests } from './reskin-test-lib.mjs';
import { extractOriginalPart } from '../src/modules/reskin/core/atlasPage.ts';
import { parseAtlasText } from '../src/modules/reskin/core/atlasWrite.ts';
import { placePartVersion, widenEvenly } from '../src/modules/reskin/core/growth.ts';
import { buildShapedOutput } from '../src/modules/reskin/core/shapedOutput.ts';
import { unpremultiply, readRect } from '../src/modules/reskin/core/image.ts';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import { renderIdle } from './reskin-pose-render.mjs';

const boxOf = (image) => ({ width: image.width, height: image.height, offsetX: 0, offsetY: 0 });
const alphaAt = (image, x, y) => image.rgba[(y * image.width + x) * 4 + 3];
const rgbaAt = (image, x, y) => [...image.rgba.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];
const sameBytes = (a, b) => a.width === b.width && a.height === b.height && Buffer.from(a.rgba).equals(Buffer.from(b.rgba));
const solidRect = (w, h, rgba = [180, 60, 80, 255]) => makeImage(w, h, () => rgba);

await runTests({
  placeSameBoxReturnsUntouched() {
    const img = solidRect(24, 24, [10, 120, 200, 255]);
    const box = boxOf(img);
    assert.equal(placePartVersion({ image: img, from: box, to: box, targetShape: img, fill: false }), img);
    const out = placePartVersion({ image: img, from: box, to: box, targetShape: img, fill: true });
    assert.ok(sameBytes(out, img));
  },

  expandTransparentKeepsOriginalPixels() {
    const original = makeImage(40, 40, (x, y) => (x >= 8 && x < 32 && y >= 8 && y < 32 ? [200, 50, 70, 255] : [0, 0, 0, 0]));
    const widened = widenEvenly(original, 0.2);
    assert.ok(widened);
    const out = placePartVersion({ image: original, from: boxOf(original), to: widened.placement, targetShape: widened.image, fill: false });
    assert.deepEqual([out.width, out.height], [widened.placement.width, widened.placement.height]);
    const ox = -widened.placement.offsetX, oy = -widened.placement.offsetY;
    for (let y = 0; y < original.height; y += 1) {
      for (let x = 0; x < original.width; x += 1) {
        assert.deepEqual(rgbaAt(out, x + ox, y + oy), rgbaAt(original, x, y));
      }
    }
    let outsideDrawn = 0;
    for (let y = 0; y < out.height; y += 1) {
      for (let x = 0; x < out.width; x += 1) {
        const inside = x >= ox && x < ox + original.width && y >= oy && y < oy + original.height;
        if (!inside && alphaAt(out, x, y) > 0) outsideDrawn += 1;
      }
    }
    assert.equal(outsideDrawn, 0, 'newly expanded ring stays completely transparent');
  },

  expandFillCoversOuterRingAt1xAnd2x() {
    const original = makeImage(40, 40, (x, y) => (x >= 8 && x < 32 && y >= 8 && y < 32 ? [190, 40, 90, 255] : [0, 0, 0, 0]));
    const widened = widenEvenly(original, 0.2);
    assert.ok(widened);
    for (const scale of [1, 2]) {
      const scaledImg = makeImage(original.width * scale, original.height * scale, (x, y) => rgbaAt(original, Math.floor(x / scale), Math.floor(y / scale)));
      const out = placePartVersion({ image: scaledImg, from: boxOf(original), to: widened.placement, targetShape: widened.image, scale, fill: true });
      assert.deepEqual([out.width, out.height], [widened.placement.width * scale, widened.placement.height * scale]);
      // Deep interior stays identical.
      const cx = (20 - widened.placement.offsetX) * scale, cy = (20 - widened.placement.offsetY) * scale;
      assert.deepEqual(rgbaAt(out, cx, cy), [190, 40, 90, 255]);
      // Newly expanded pixels inside targetShape get filled.
      const expandedLeft = (8 - 4 - widened.placement.offsetX) * scale;
      const expandedMidY = (20 - widened.placement.offsetY) * scale;
      assert.ok(alphaAt(out, expandedLeft, expandedMidY) === 255, `scale ${scale}: outer ring is filled`);
      // And outer corner outside targetShape stays transparent.
      assert.equal(alphaAt(out, 0, 0), 0, `scale ${scale}: corner stays transparent`);
    }
  },

  expandFillDoesNotTouchUnexpandedSide() {
    // `from` already covers the right side up to x=44; `targetShape` grows only on the left.
    const base = makeImage(40, 40, (x, y) => (x >= 10 && x < 30 && y >= 10 && y < 30 ? [120, 120, 200, 255] : [0, 0, 0, 0]));
    const from = { width: 50, height: 40, offsetX: 0, offsetY: 0 };
    const image = makeImage(50, 40, (x, y) => (x >= 10 && x < 44 && y >= 10 && y < 30 ? (x >= 42 ? [255, 0, 0, 255] : [120, 120, 200, 255]) : [0, 0, 0, 0]));
    const to = { width: 50, height: 40, offsetX: -6, offsetY: 0 };
    const targetShape = makeImage(50, 40, (x, y) => (x >= 4 && x < 50 && y >= 10 && y < 30 ? [0, 0, 0, 255] : [0, 0, 0, 0]));
    // Right side (x=42..43 in image coords -> x=48..49 in `to` coords) is NOT adjacent to added pixels (which are on x=4..15).
    const out = placePartVersion({ image, from, to, targetShape, fill: true });
    assert.deepEqual(rgbaAt(out, 48, 20), [255, 0, 0, 255], 'unexpanded side keeps exact original outline pixels');
    assert.ok(alphaAt(out, 6, 20) === 255, 'left expanded side is filled');
  },

  shrinkCropsAndMasksToSmallerBox() {
    const original = makeImage(40, 40, (x, y) => (x >= 10 && x < 30 && y >= 10 && y < 30 ? [30, 180, 90, 255] : [0, 0, 0, 0]));
    const big = widenEvenly(original, 0.25);
    assert.ok(big);
    const bigPainted = makeImage(big.image.width, big.image.height, (x, y) => (big.image.rgba[(y * big.image.width + x) * 4 + 3] > 0 ? [30, 180, 90, 255] : [0, 0, 0, 0]));
    const small = widenEvenly(original, 0.1);
    assert.ok(small);
    const shrunk10 = placePartVersion({ image: bigPainted, from: big.placement, to: small.placement, targetShape: small.image, fill: false });
    assert.deepEqual([shrunk10.width, shrunk10.height], [small.placement.width, small.placement.height]);
    assert.equal(alphaAt(shrunk10, 0, 0), 0);
    const shrunk0 = placePartVersion({ image: bigPainted, from: big.placement, to: boxOf(original), targetShape: original, fill: false });
    assert.deepEqual([shrunk0.width, shrunk0.height], [original.width, original.height]);
    assert.equal(alphaAt(shrunk0, 0, 0), 0, 'outside template outline is masked off');
    assert.deepEqual(rgbaAt(shrunk0, 20, 20), [30, 180, 90, 255]);
  },

  perPartDifferentSharesOnRealTemplate() {
    const loaded = loadDistTemplate('205张让');
    const originals = loaded.loadOriginals();
    const pagePma = loaded.loadPagePma();
    const skel = loaded.readBytes(loaded.runtime.skeletonPath);
    const atlasText = new TextDecoder().decode(loaded.readBytes(loaded.runtime.atlasPath));
    const all = new Map(loaded.runtime.parts.map((p) => [p.regionName, originals.get(p.regionName) ?? extractOriginalPart(pagePma, p.region)]));

    const qun2Orig = all.get('qun2'), yxiaobiOrig = all.get('yxiaobi'), shenOrig = all.get('shen');
    const qun2Wide = widenEvenly(qun2Orig, 0.1);
    const yxiaobiWide = widenEvenly(yxiaobiOrig, 0.2);
    assert.ok(qun2Wide && yxiaobiWide);
    const qun2Img = placePartVersion({ image: qun2Orig, from: boxOf(qun2Orig), to: qun2Wide.placement, targetShape: qun2Wide.image, fill: false });
    const yxiaobiImg = placePartVersion({ image: yxiaobiOrig, from: boxOf(yxiaobiOrig), to: yxiaobiWide.placement, targetShape: yxiaobiWide.image, fill: true });

    const output = buildShapedOutput({
      skelBytes: skel, atlasText, pagesPma: [pagePma], idle: null,
      widened: [
        { regionName: 'qun2', original: qun2Orig, widened: qun2Wide, image: qun2Img },
        { regionName: 'yxiaobi', original: yxiaobiOrig, widened: yxiaobiWide, image: yxiaobiImg },
      ],
    });
    const outAtlas = parseAtlasText(output.atlasText);
    const oldAtlas = parseAtlasText(atlasText);
    const findRegion = (doc, name) => doc.pages.flatMap((page, idx) => page.regions.filter((r) => r.name === name).map((r) => ({ ...r, pageIdx: idx })))[0];
    const oldShen = findRegion(oldAtlas, 'shen'), newShen = findRegion(outAtlas, 'shen');
    assert.deepEqual([newShen.x, newShen.y, newShen.packedWidth, newShen.packedHeight], [oldShen.x, oldShen.y, oldShen.packedWidth, oldShen.packedHeight], '0% part stays at original slot');
    const newQun2 = findRegion(outAtlas, 'qun2'), newYxiaobi = findRegion(outAtlas, 'yxiaobi');
    assert.ok(newQun2.packedWidth >= qun2Wide.placement.width && newQun2.packedHeight >= qun2Wide.placement.height);
    assert.ok(newYxiaobi.packedWidth >= yxiaobiWide.placement.width && newYxiaobi.packedHeight >= yxiaobiWide.placement.height);

    // The skeleton round-trips cleanly and renders via pixi-spine.
    const doc = readSkel(output.skeleton);
    assert.ok(doc.skins.length > 0);
    const atlasQun2 = unpremultiply(readRect(output.pagesPma[newQun2.pageIdx].image, newQun2.x, newQun2.y, newQun2.packedWidth, newQun2.packedHeight));
    const atlasYxiaobi = unpremultiply(readRect(output.pagesPma[newYxiaobi.pageIdx].image, newYxiaobi.x, newYxiaobi.y, newYxiaobi.packedWidth, newYxiaobi.packedHeight));
    assert.equal(alphaAt(atlasQun2, 0, 0), 0, 'qun2 transparent padding');
    const expandedImages = new Map(all);
    expandedImages.set('qun2', atlasQun2);
    expandedImages.set('yxiaobi', atlasYxiaobi);
    const rendered = renderIdle(output.skeleton, expandedImages);
    assert.ok(rendered.guide.width === 1024);
    assert.ok(!sameBytes(atlasQun2, qun2Orig) && !sameBytes(atlasYxiaobi, yxiaobiOrig));
  },

  emptyVersionImageDoesNotCrash() {
    const empty = makeImage(20, 20);
    const target = solidRect(30, 30, [0, 0, 0, 255]);
    const out = placePartVersion({ image: empty, from: boxOf(empty), to: { width: 30, height: 30, offsetX: -5, offsetY: -5 }, targetShape: target, fill: true });
    assert.deepEqual([out.width, out.height], [30, 30]);
    assert.equal(alphaAt(out, 15, 15), 0);
  },
});
