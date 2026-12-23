#!/usr/bin/env node
// Tests for exploded-sheet connected-component slicing, multi-piece combining, rect cropping,
// premultiplied affine compositing, and Spine skeleton/atlas write-back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  clipImageToOutline, combineExplodedPieces, composePieceIntoBox, cropExplodedRect,
  initialPasteTransform, opaqueBoundsOf, pasteWorkspaceBox, sliceExplodedPieces, tightPastePlacement,
} from '../src/modules/reskin/core/explodedSlice.ts';
import { extractExplodedSheet, fakeExplodedSheet } from '../src/modules/reskin/core/freePart.ts';
import { parseAtlasText } from '../src/modules/reskin/core/atlasWrite.ts';
import { createImage, premultiply } from '../src/modules/reskin/core/image.ts';
import { buildShapedOutput } from '../src/modules/reskin/core/shapedOutput.ts';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import { decodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { makeImage, runTests } from './reskin-test-lib.mjs';

const pixelAt = (img, x, y) => [...img.rgba.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

await runTests({
  slicesFakeExplodedSheetInReadingOrder() {
    const raw = fakeExplodedSheet('#22cc44');
    const transparent = extractExplodedSheet(raw, '#22cc44');
    const pieces = sliceExplodedPieces(transparent);
    assert.equal(pieces.length, 7, `expected 7 floating pieces, got ${pieces.length}`);
    assert.deepEqual(pieces.map((p) => p.id), [1, 2, 3, 4, 5, 6, 7]);
    // Top piece (#1) is the head around y=80..300, x=663..873.
    assert.ok(pieces[0].y < 120 && pieces[0].x > 600 && pieces[0].x < 720, `piece #1 should be head, got (${pieces[0].x}, ${pieces[0].y})`);
    for (const piece of pieces) {
      assert.ok(piece.width > 50 && piece.height > 50);
      assert.ok(piece.pixelCount > 1000);
    }
  },

  isolatesOverlappingBoundingBoxesWithoutNeighborBleed() {
    // Two L-shaped / diagonal pieces whose bounding boxes overlap strongly, separated by a 4px transparent gap.
    const sheet = createImage(160, 160);
    const fillRect = (x0, y0, x1, y1, rgba) => {
      for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) sheet.rgba.set(rgba, (y * sheet.width + x) * 4);
    };
    // Red L-shape at top-left wrapping around bottom-right
    fillRect(10, 10, 110, 34, [230, 30, 30, 255]);
    fillRect(10, 10, 34, 110, [230, 30, 30, 255]);
    // Blue block nested inside the red L's bounding box (46..120, 46..120)
    fillRect(46, 46, 120, 120, [25, 90, 235, 255]);

    const pieces = sliceExplodedPieces(sheet, { minPixels: 40 });
    assert.equal(pieces.length, 2);
    const red = pieces.find((p) => p.x === 10);
    const blue = pieces.find((p) => p.x === 46);
    assert.ok(red && blue, 'both L-shape and nested blue block found');
    // Inside red's bounding box at local (60, 60) -> sheet (70, 70), blue sits there, so red's cutout MUST stay transparent!
    assert.equal(pixelAt(red.image, 60, 60)[3], 0, 'neighbor pixels inside overlapping bbox must NOT bleed into red piece');
    assert.deepEqual(pixelAt(red.image, 5, 5), [230, 30, 30, 255]);
    assert.deepEqual(pixelAt(blue.image, 10, 10), [25, 90, 235, 255]);
  },

  absorbsNearbyFragmentDropsDistantDustAndKeepsAntiAliasedFringe() {
    const sheet = createImage(200, 200);
    // Main piece 40x40 at (40, 40)
    for (let y = 40; y < 80; y += 1) for (let x = 40; x < 80; x += 1) sheet.rgba.set([200, 140, 40, 255], (y * 200 + x) * 4);
    // Soft anti-aliased fringe at x=39 (alpha = 12 < threshold 24)
    sheet.rgba.set([200, 140, 40, 12], (50 * 200 + 39) * 4);
    // Nearby small fragment (4x4 = 16 px) 3 pixels below main piece
    for (let y = 83; y < 87; y += 1) for (let x = 50; x < 54; x += 1) sheet.rgba.set([200, 140, 40, 255], (y * 200 + x) * 4);
    // Distant dust speck (3x3 = 9 px) far away at (170, 170)
    for (let y = 170; y < 173; y += 1) for (let x = 170; x < 173; x += 1) sheet.rgba.set([10, 10, 10, 255], (y * 200 + x) * 4);

    const pieces = sliceExplodedPieces(sheet, { minPixels: 60, absorbGap: 6 });
    assert.equal(pieces.length, 1, 'distant dust dropped and nearby fragment absorbed');
    assert.equal(pieces[0].x, 39, '1px anti-aliased fringe preserved');
    assert.equal(pieces[0].y + pieces[0].height, 87, 'nearby fragment included in parent bbox');
    assert.equal(pixelAt(pieces[0].image, 0, 10)[3], 12, 'anti-aliased fringe alpha preserved');
  },

  combinesMultiplePiecesAndCropsCustomRect() {
    const sheet = createImage(120, 120);
    for (let y = 10; y < 30; y += 1) for (let x = 10; x < 30; x += 1) sheet.rgba.set([255, 0, 0, 255], (y * 120 + x) * 4);
    for (let y = 40; y < 60; y += 1) for (let x = 50; x < 70; x += 1) sheet.rgba.set([0, 255, 0, 255], (y * 120 + x) * 4);
    const pieces = sliceExplodedPieces(sheet, { minPixels: 40 });
    assert.equal(pieces.length, 2);

    const merged = combineExplodedPieces(pieces);
    assert.ok(merged);
    assert.deepEqual([merged.x, merged.y, merged.width, merged.height], [10, 10, 60, 50]);
    assert.deepEqual(pixelAt(merged.image, 5, 5), [255, 0, 0, 255]);
    assert.deepEqual(pixelAt(merged.image, 45, 35), [0, 255, 0, 255]);
    assert.equal(pixelAt(merged.image, 25, 25)[3], 0);

    const cropped = cropExplodedRect(sheet, { x: 42, y: 32, width: 40, height: 40 });
    assert.ok(cropped);
    assert.deepEqual([cropped.x, cropped.y, cropped.width, cropped.height], [50, 40, 20, 20]);
    assert.deepEqual(pixelAt(cropped.image, 10, 10), [0, 255, 0, 255]);
  },

  composesAffineTransformRotationFlipWithoutDarkHalo() {
    // Asymmetric 20x10 bright yellow piece with a bright cyan marker on its right end (+x).
    const piece = makeImage(20, 10, (x) => (x >= 14 ? [40, 240, 240, 255] : [250, 230, 60, 255]));
    const original = makeImage(40, 40, (x, y) => (x >= 10 && x < 30 && y >= 10 && y < 30 ? [120, 120, 120, 255] : [0, 0, 0, 0]));
    const init = initialPasteTransform(piece, original);
    assert.equal(init.transform.centerX, 20);
    assert.equal(init.transform.centerY, 20);
    assert.equal(init.baseScale, 1);

    const box = pasteWorkspaceBox(original, { canExpand: true, roomRatio: 0.5 });
    // Rotate +90° clockwise: right end (+x, cyan) must move to bottom (+y)!
    const rotated = composePieceIntoBox(piece, box, { ...init.transform, rotation: 90 }, 1);
    const localCenter = [20 - box.offsetX, 20 - box.offsetY];
    const bottomPixel = pixelAt(rotated, localCenter[0], localCenter[1] + 7);
    const topPixel = pixelAt(rotated, localCenter[0], localCenter[1] - 7);
    assert.ok(bottomPixel[2] > 200 && bottomPixel[0] < 80, `clockwise +90° should place cyan marker at bottom, got ${bottomPixel}`);
    assert.ok(topPixel[0] > 220 && topPixel[1] > 200, `clockwise +90° should place yellow end at top, got ${topPixel}`);

    // Flip horizontally (rotation 0): cyan marker moves from right (+x) to left (-x).
    const flipped = composePieceIntoBox(piece, box, { ...init.transform, flipX: true }, 1);
    const leftPixel = pixelAt(flipped, localCenter[0] - 7, localCenter[1]);
    assert.ok(leftPixel[2] > 200 && leftPixel[0] < 80, `flipX should move cyan marker to left, got ${leftPixel}`);

    // Premultiplied bilinear edge check at half-pixel offset: semi-transparent edge must stay bright (no dark RGB halo).
    const shifted = composePieceIntoBox(piece, box, { ...init.transform, centerX: 20.5, centerY: 20.5 }, 2);
    let checkedSoft = 0;
    for (let i = 0; i < shifted.rgba.length; i += 4) {
      const a = shifted.rgba[i + 3];
      if (a > 20 && a < 235) {
        checkedSoft += 1;
        const maxRgb = Math.max(shifted.rgba[i], shifted.rgba[i + 1], shifted.rgba[i + 2]);
        assert.ok(maxRgb > 200, `semi-transparent edge pixel had dark halo: rgb=(${shifted.rgba[i]},${shifted.rgba[i + 1]},${shifted.rgba[i + 2]}) a=${a}`);
      }
    }
    assert.ok(checkedSoft > 10, 'verified soft anti-aliased edge pixels');

    // Tight placement and outline clip
    const tight = tightPastePlacement(rotated, box, 2);
    assert.ok(tight && tight.width <= 16 && tight.height <= 26, `expected tight box around rotated 10x20 piece, got ${JSON.stringify(tight)}`);

    const clipped = composePieceIntoBox(piece, { offsetX: 0, offsetY: 0, width: 40, height: 40 }, { ...init.transform, scale: 1.8 }, 1);
    clipImageToOutline(clipped, original);
    assert.equal(pixelAt(clipped, 4, 20)[3], 0, 'pixels outside template outline are clipped');
    assert.ok(pixelAt(clipped, 20, 20)[3] > 200, 'pixels inside template outline survive');
    assert.ok(opaqueBoundsOf(clipped, 4));
  },

  roundTripsPastedFreePartIntoRealTemplateSkeletonAndAtlas() {
    const assetDir = path.resolve(import.meta.dirname, '../dist/template-assets/templates/217双刀兵');
    const catalogPath = path.resolve(import.meta.dirname, '../dist/template-assets/catalog.json');
    if (!fs.existsSync(assetDir) || !fs.existsSync(catalogPath)) return;
    const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    const tpl = catalog.templates.find((entry) => entry.templateId === '217双刀兵');
    assert.ok(tpl, '217双刀兵 template exists in dist/template-assets');

    const runtime = tpl.runtimeSets[0];
    const skelBytes = new Uint8Array(fs.readFileSync(path.resolve(import.meta.dirname, '../dist/template-assets', runtime.skeletonRelativePath)));
    const atlasText = fs.readFileSync(path.resolve(import.meta.dirname, '../dist/template-assets', runtime.atlasRelativePath), 'utf8');
    const pageBytes = new Uint8Array(fs.readFileSync(path.resolve(import.meta.dirname, '../dist/template-assets', runtime.pages[0].relativePath)));
    const decodedPage = decodeStrictRgbaPng(pageBytes);
    const pagePma = { width: decodedPage.width, height: decodedPage.height, rgba: new Uint8Array(decodedPage.rgba) };

    const targetPart = runtime.parts.find((p) => p.regionName === 'shenti') ?? runtime.parts[0];
    const origW = targetPart.region.originalWidth, origH = targetPart.region.originalHeight;
    const original = makeImage(origW, origH, (x, y) => (x >= 4 && x < origW - 4 && y >= 4 && y < origH - 4 ? [100, 100, 100, 255] : [0, 0, 0, 0]));
    // Paste a piece 30% wider than the original part
    const newPiece = makeImage(Math.round(origW * 1.3), Math.round(origH * 1.25), () => [210, 70, 55, 255]);
    const box = pasteWorkspaceBox(original, { canExpand: true });
    const transform = { centerX: origW / 2, centerY: origH / 2, scale: 1, rotation: 12, flipX: false, flipY: false };
    const raw1x = composePieceIntoBox(newPiece, box, transform, 1);
    const tight = tightPastePlacement(raw1x, box, 2);
    assert.ok(tight);
    const composed = composePieceIntoBox(newPiece, tight, transform, 1);

    const shaped = buildShapedOutput({
      skelBytes,
      atlasText,
      pagesPma: [pagePma],
      widened: [{ regionName: targetPart.regionName, original, widened: { image: composed, placement: tight }, image: composed }],
    });
    assert.ok(shaped.skeleton.length > 0);
    const reparsedSkel = readSkel(shaped.skeleton);
    assert.ok(reparsedSkel.bones.length > 0);
    const reparsedAtlas = parseAtlasText(shaped.atlasText);
    const foundRegion = reparsedAtlas.pages.flatMap((p) => p.regions).find((r) => r.name === targetPart.regionName);
    assert.ok(foundRegion, 'repacked atlas contains pasted region');
    assert.ok(foundRegion.packedWidth >= tight.width || foundRegion.packedHeight >= tight.height, 'atlas region grew to fit expanded pasted silhouette');
    assert.ok(premultiply(composed).rgba.length === composed.rgba.length);
  },
});
