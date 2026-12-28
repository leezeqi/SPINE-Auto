#!/usr/bin/env node
// Outline widening: new vertices around a part's mesh, which parts grow after the pose image, and the
// skeleton, atlas and pages that come out — on all 17 shipped templates.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { codeRoot, listDistTemplateIds, loadDistTemplate, makeImage, runTests } from './reskin-test-lib.mjs';
import { readSkel, refString, writeSkel } from '../src/modules/reskin/skel/codec.ts';
import { createSkeletonEvaluator, evaluateAnimationPose, meshSetupWorldPoints, meshWorldPoints, setupWorldTransforms, skelAnimationDuration } from '../src/modules/reskin/skel/pose.ts';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { extractOriginalPart } from '../src/modules/reskin/core/atlasPage.ts';
import { smoothMap } from '../src/modules/reskin/core/smoothMap.ts';
import { extractMeshBoneChain } from '../src/modules/reskin/core/clothChains.ts';
import { countInvertedTriangles, countPolygonSelfIntersections, meshGeometryDiagnostics, meshWeightHub, partUses, widenInPlace } from '../src/modules/reskin/core/widenSkeleton.ts';
import { canWiden, isHead, isOrnament, templateFacing } from '../src/modules/reskin/core/bodyParts.ts';
import { headPlacement, layInto } from '../src/modules/reskin/core/headPicture.ts';
import { adjustHead, fitHead, fitInBox, headGauge, headShiftInImage, headTurnInImage, isHeadMirrored, placeHead, placeHeadInBox } from '../src/modules/reskin/core/headFit.ts';
import { largestCircle } from '../src/modules/reskin/core/distance.ts';
import { resizeRgba } from '../src/modules/reskin/core/resample.ts';
import { poseMaps, shownRegions, slotsOnHead } from '../src/modules/reskin/core/poseGeometry.ts';
import { clampGrowth, EVEN_GROWTH, findGrowth, framePose, growEvenly, headMarks, straightenHead } from '../src/modules/reskin/core/growth.ts';
import { cutHeadOff, layHead, mirrorHead, withoutHead } from '../src/modules/reskin/core/poseHead.ts';
import { weaponSlots } from '../src/modules/reskin/core/weaponSkeleton.ts';
import { parseAtlasText, repackAtlas, writeAtlasText, ATLAS_MAX_SIDE } from '../src/modules/reskin/core/atlasWrite.ts';
import { buildShapedOutput } from '../src/modules/reskin/core/shapedOutput.ts';
import { cutRequest, laidOutOriginal, prepareReskin, sheetPictures, sheetSizes } from '../src/modules/reskin/core/pipeline.ts';
import { fakeRepaintSheet } from '../src/modules/reskin/core/fakeRepaint.ts';
import { extractWeapon, fakeRepaintWeapon, planWeaponCanvas } from '../src/modules/reskin/core/weaponImage.ts';
import { channelDistance, parseHexColor, readRect, unpremultiply } from '../src/modules/reskin/core/image.ts';
import { RESKIN_PRESETS } from '../src/modules/reskin/core/presets.generated.ts';
import { renderIdle, skeletonDataOf, spine } from './reskin-pose-render.mjs';

const loadedCache = new Map();
/** One template: its skeleton bytes, character parts and their original pictures. */
function templateOf(id) {
  if (!loadedCache.has(id)) {
    const loaded = loadDistTemplate(id), originals = loaded.loadOriginals();
    const parts = classifyParts(loaded.template).filter((part) => part.lane === 'character');
    let page = null;
    const images = new Map(parts.map((part) => [part.regionName, originals.get(part.regionName) ?? extractOriginalPart(page ??= loaded.loadPagePma(), part.region)]));
    loadedCache.set(id, { template: loaded.template, skel: loaded.readBytes(loaded.runtime.skeletonPath), parts, images });
  }
  return loadedCache.get(id);
}

/** The solid pixels of the picture's largest piece (a few pictures carry stray specks far from the part). */
function solidPiece(image) {
  const { width, height, rgba } = image, seen = new Uint8Array(width * height);
  let best = [];
  for (let first = 0; first < seen.length; first += 1) {
    if (seen[first] || rgba[first * 4 + 3] < 128) continue;
    const piece = [first]; seen[first] = 1;
    for (let head = 0; head < piece.length; head += 1) {
      const x = piece[head] % width, y = (piece[head] - x) / width;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        const next = ny * width + nx;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height || seen[next] || rgba[next * 4 + 3] < 128) continue;
        seen[next] = 1; piece.push(next);
      }
    }
    if (piece.length > best.length) best = piece;
  }
  return best.map((index) => [index % width, Math.floor(index / width)]);
}

/** The picture grown by `distance` px all around (or only where `keep` says), in one flat colour. */
function grown(original, distance, keep = () => true) {
  const pad = Math.ceil(distance) + 2, width = original.width + 2 * pad, height = original.height + 2 * pad;
  const image = makeImage(width, height);
  const solid = solidPiece(original);
  const near = new Uint8Array(width * height), r = Math.floor(distance);
  const edge = solid.filter(([x, y]) => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => { const nx = x + dx, ny = y + dy; return nx < 0 || ny < 0 || nx >= original.width || ny >= original.height || original.rgba[(ny * original.width + nx) * 4 + 3] < 128; }));
  for (const [x, y] of edge) for (let dy = -r; dy <= r; dy += 1) { const span = Math.floor(Math.sqrt(distance * distance - dy * dy)), row = (y + pad + dy) * width; near.fill(1, row + x + pad - span, row + x + pad + span + 1); }
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const ox = x - pad, oy = y - pad, inside = ox >= 0 && oy >= 0 && ox < original.width && oy < original.height;
    const from = inside ? (oy * original.width + ox) * 4 : -1, to = (y * width + x) * 4;
    if (inside && original.rgba[from + 3] > 0) image.rgba.set(original.rgba.subarray(from, from + 4), to);
    else if (near[y * width + x] && keep(ox, oy)) image.rgba.set([200, 60, 60, 255], to);
  }
  return { image, placement: { width, height, offsetX: -pad, offsetY: -pad } };
}
const growthOf = (original) => Math.max(4, 0.12 * Math.sqrt(original.width * original.height));
const meshOf = (doc, use) => doc.skins[use.skin].slots.find((group) => group.slot === use.slot).entries[use.entry].attachment;
const deformsOf = (doc, use) => {
  const key = doc.skins[use.skin].slots.find((group) => group.slot === use.slot).entries[use.entry].key;
  return doc.animations.flatMap((animation) => animation.deform.filter((d) => d.skin === use.skin).flatMap((d) => d.slots.filter((s) => s.slot === use.slot).flatMap((s) => s.attachments.filter((a) => a.key === key).map((a) => a.frames))));
};
const entriesPerVertex = (mesh) => (mesh.vertices.weighted ? mesh.vertices.perVertex.map((list) => list.length) : new Array(mesh.uvs.length / 2).fill(1));
/** One deform frame as full per-vertex offset lists. */
function offsetsOf(mesh, frame) {
  const counts = entriesPerVertex(mesh), full = new Float64Array(counts.reduce((sum, count) => sum + count, 0) * 2);
  full.set(frame.values, frame.start);
  let at = 0;
  return counts.map((count) => { const part = [...full.slice(at, at + count * 2)]; at += count * 2; return part; });
}
/** Every mesh use of every character part, before and after the part grew. */
function* widenedMeshes() {
  for (const id of listDistTemplateIds()) {
    const { skel, parts, images } = templateOf(id);
    const before = readSkel(skel), after = readSkel(skel);
    for (const part of parts) {
      const original = images.get(part.regionName), uses = partUses(before, part.regionName);
      if (!uses.length) continue;
      const widened = grown(original, growthOf(original));
      const canvas = widenInPlace(after, part.regionName, original, widened);
      for (const use of uses) yield { id, part, original, widened, canvas, use, before: before, after: after, old: meshOf(before, use), next: meshOf(after, use) };
    }
  }
}
let widenedCache = null;
const allWidened = () => (widenedCache ??= [...widenedMeshes()]);
const pixelOf = (mesh, index, canvas) => [mesh.uvs[index * 2] * canvas.width + canvas.offsetX, mesh.uvs[index * 2 + 1] * canvas.height + canvas.offsetY];
/** Which old vertex each new vertex shows at the same picture place and same setup position, or -1 for a ring vertex. */
function oldIndexes({ old, next, original, canvas, before, after, use }) {
  const slotBone = before.slots[use.slot].bone;
  const a = meshSetupWorldPoints(before, old, slotBone), b = meshSetupWorldPoints(after, next, slotBone);
  const free = new Set(a.map((_, index) => index));
  return b.map(([x, y], index) => {
    const [px, py] = pixelOf(next, index, canvas);
    for (const candidate of free) {
      if (Math.abs(a[candidate][0] - x) > 1e-2 || Math.abs(a[candidate][1] - y) > 1e-2) continue;
      if (Math.abs(old.uvs[candidate * 2] * original.width - px) > 1e-2 || Math.abs(old.uvs[candidate * 2 + 1] * original.height - py) > 1e-2) continue;
      free.delete(candidate); return candidate;
    }
    return -1;
  });
}

const BACKGROUND = [33, 217, 33];
const poseCache = new Map();
/** The template as captured for the pose step (its weapon hidden), plus everything findGrowth needs. */
function posedTemplate(id) {
  if (!poseCache.has(id)) {
    const { template, skel, images } = templateOf(id), loaded = loadDistTemplate(id), originals = loaded.loadOriginals();
    let page = null;
    const all = new Map(loaded.runtime.parts.map((part) => [part.regionName, originals.get(part.regionName) ?? extractOriginalPart(page ??= loaded.loadPagePma(), part.region)]));
    const doc = readSkel(skel), hiddenSlots = weaponSlots(template, doc);
    poseCache.set(id, { id, template, skel, doc, images, all, hiddenSlots, frame: renderIdle(skel, all, { hiddenSlots }) });
  }
  return poseCache.get(id);
}
/** A pose image: `mask(x, y)` says where the character is; its colours come from `colour(x, y)`. */
function poseImage(mask, colour) {
  return makeImage(1024, 1024, (x, y) => (mask(x, y) ? [...colour(x, y), 255] : [...BACKGROUND, 255]));
}
const solidAt = (frame) => (x, y) => x >= 0 && y >= 0 && x < 1024 && y < 1024 && frame.guide.rgba[(y * 1024 + x) * 4 + 3] >= 128;
/** The template's own colours with red and blue swapped: another character with the same outline. */
const recoloured = (frame) => (x, y) => { const at = (Math.max(0, Math.min(1023, y)) * 1024 + Math.max(0, Math.min(1023, x))) * 4; return [frame.guide.rgba[at + 2], Math.min(frame.guide.rgba[at + 1], 150), frame.guide.rgba[at]]; };
const ROBE = [180, 60, 170];
/** The outline grown sideways by `distance` px between two heights (fractions of the character's height), painted in one robe colour. */
function widerPose(posed, distance, top, bottom) {
  const { frame } = posed, solid = solidAt(frame);
  const regions = new Map(poseMaps(posed.doc, frame, posed.images).map((map) => [map.slot, map.regionName]));
  const regionAt = (x, y) => regions.get(frame.slotAt[y * 1024 + x] - 1);
  let minY = 1024, maxY = 0; for (let y = 0; y < 1024; y += 1) for (let x = 0; x < 1024; x += 1) if (solid(x, y) && regionAt(x, y)) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  const y0 = minY + (maxY - minY) * top, y1 = minY + (maxY - minY) * bottom;
  const added = new Uint8Array(1024 * 1024);
  // Only next to a part that may widen, so the expected result is unambiguous.
  for (let y = Math.ceil(y0); y < y1; y += 1) for (let x = 0; x < 1024; x += 1) {
    if (!solid(x, y) || !regionAt(x, y) || !canWiden(posed.id, regionAt(x, y))) continue;
    for (const step of [-1, 1]) if (!solid(x + step, y)) for (let k = 1; k <= distance; k += 1) { if (solid(x + step * k, y)) break; if (x + step * k >= 0 && x + step * k < 1024) added[y * 1024 + x + step * k] = 1; }
  }
  const base = recoloured(frame);
  return { image: poseImage((x, y) => solid(x, y) || added[y * 1024 + x] === 1, (x, y) => (solid(x, y) ? base(x, y) : ROBE)), added };
}
const growthFor = (posed, pose) => findGrowth({ templateId: posed.id, template: posed.template, doc: posed.doc, frame: posed.frame, pose, originals: posed.images });
/** The template with the found parts widened, drawn in the same picture frame. */
function renderWidened(posed, parts) {
  const doc = readSkel(posed.skel), images = new Map(posed.all);
  for (const [regionName, widened] of parts) {
    const canvas = widenInPlace(doc, regionName, posed.images.get(regionName), widened, posed.frame);
    images.set(regionName, makeImage(canvas.width, canvas.height, (x, y) => {
      const ix = x + canvas.offsetX - widened.placement.offsetX, iy = y + canvas.offsetY - widened.placement.offsetY;
      return ix >= 0 && iy >= 0 && ix < widened.image.width && iy < widened.image.height ? widened.image.rgba.subarray((iy * widened.image.width + ix) * 4, (iy * widened.image.width + ix) * 4 + 4) : [0, 0, 0, 0];
    }));
  }
  return renderIdle(writeSkel(doc), images, { hiddenSlots: posed.hiddenSlots, view: posed.frame.worldToImage });
}

/** The run's material for one template: the wider parts, the parts sheets laid out with them, and the offline repaint cut back out. */
function widenedRun(id) {
  const posed = posedTemplate(id), loaded = loadDistTemplate(id), pose = widerPose(posed, 24, 0.45, 0.8).image;
  const found = growthFor(posed, pose), pagePma = loaded.loadPagePma();
  const prepared = prepareReskin({ template: posed.template, pagePma, originals: loaded.loadOriginals(), widened: found.parts });
  const versions = new Map();
  const sheets = prepared.sheets.map((plan, index) => cutRequest(plan, fakeRepaintSheet(prepared.sheetImages[index], plan.backgroundColor), prepared.originals));
  for (const cut of sheets) for (const part of cut.parts) versions.set(part.regionName, part);
  return { posed, loaded, found, pagePma, prepared, versions, atlasText: new TextDecoder().decode(loaded.readBytes(loaded.runtime.atlasPath)) };
}
/** A pose image with a tuft of hair standing far out of the template's head, and the whole head in new colours. */
/** SKIN is no human colour, so that the head is not moved by its chin; FACE is one. */
const HAIR = [200, 200, 215], SKIN = [190, 215, 250], FACE = [250, 215, 200];
function newHeadPose(posed) {
  const { frame } = posed, solid = solidAt(frame), base = recoloured(frame);
  const headSlots = new Set([...shownRegions(posed.doc, frame)].filter(([, region]) => isHead(posed.id, region)).map(([slot]) => slot + 1));
  let minX = 1024, maxX = 0, minY = 1024, maxY = 0;
  for (let at = 0; at < frame.slotAt.length; at += 1) if (headSlots.has(frame.slotAt[at])) { const x = at % 1024, y = (at - x) / 1024; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, size = Math.max(maxX - minX, maxY - minY);
  const tuft = new Uint8Array(1024 * 1024);
  // Straight out of the head's own outline, wherever nothing stands next to it.
  for (let y = Math.ceil(minY + (maxY - minY) * 0.2); y < minY + (maxY - minY) * 0.5; y += 1) for (const step of [-1, 1]) {
    let x = step < 0 ? minX : maxX; while (x > 0 && x < 1023 && !headSlots.has(frame.slotAt[y * 1024 + x])) x -= step;
    for (let k = 1; k <= size * 0.12 && x + step * k >= 0 && x + step * k < 1024 && !solid(x + step * k, y); k += 1) tuft[y * 1024 + x + step * k] = 1;
  }
  const image = poseImage((x, y) => solid(x, y) || tuft[y * 1024 + x] === 1, (x, y) => (tuft[y * 1024 + x] ? HAIR : headSlots.has(frame.slotAt[y * 1024 + x]) ? (y < cy ? HAIR : SKIN) : base(x, y)));
  return { image, tuft, headSlots };
}

/** A region's picture as an atlas holds it (these are all stored unrotated and untrimmed). */
function fromAtlas(output, name) {
  const doc = parseAtlasText(output.atlasText);
  for (const [index, page] of doc.pages.entries()) { const region = page.regions.find((entry) => entry.name === name); if (region) return unpremultiply(readRect(output.pagesPma[index].image, region.x, region.y, region.packedWidth, region.packedHeight)); }
  throw new Error(`no ${name} in the atlas`);
}
const samePixels = (a, b) => a.width === b.width && a.height === b.height && Buffer.from(a.rgba).equals(Buffer.from(b.rgba));

await runTests({
  smoothMapReproducesAnAffineMap() {
    const affine = ([x, y]) => [2 * x - 0.5 * y + 30, 0.25 * x - 1.5 * y - 7];
    const from = [[0, 0], [40, 3], [38, 60], [2, 57], [20, 30]];
    const map = smoothMap(from, from.map(affine));
    for (const point of [[0, 0], [-15, 20], [60, 80], [20.5, 10.25]]) {
      const got = map(...point), want = affine(point);
      assert.ok(Math.hypot(got[0] - want[0], got[1] - want[1]) < 1e-6, `${point}: ${got} instead of ${want}`);
    }
  },

  smoothMapPassesThroughItsPoints() {
    // Two halves that moved differently (a bent sleeve): the map follows each half near it.
    const from = [[0, 0], [10, 0], [20, 0], [30, 0], [0, 10], [10, 10], [20, 10], [30, 10]];
    const to = from.map(([x, y]) => (x < 15 ? [x, y] : [x + (x - 15) * 0.2, y + (x - 15) * 0.4]));
    const map = smoothMap(from, to);
    from.forEach((point, index) => { const got = map(...point); assert.ok(Math.hypot(got[0] - to[index][0], got[1] - to[index][1]) < 0.5, `${point}: ${got}`); });
  },

  originalVerticesStayPut() {
    let meshes = 0, regions = 0;
    for (const item of allWidened()) {
      const { old, next, id, part } = item;
      if (old.type === 'region') { regions += 1; continue; }
      meshes += 1;
      const map = oldIndexes(item);
      assert.equal(map.filter((index) => index >= 0).length, old.uvs.length / 2, `${id}/${part.regionName}: every old vertex is still there, unmoved`);
      const keptTriangles = new Set();
      for (let i = 0; i < next.triangles.length; i += 3) { const tri = [0, 1, 2].map((k) => map[next.triangles[i + k]]); if (tri.every((index) => index >= 0)) keptTriangles.add([...tri].sort((a, b) => a - b).join(',')); }
      for (let i = 0; i < old.triangles.length; i += 3) assert.ok(keptTriangles.has([0, 1, 2].map((k) => old.triangles[i + k]).sort((a, b) => a - b).join(',')), `${id}/${part.regionName}: an old triangle is missing`);
    }
    assert.ok(meshes > 400 && regions > 80, `${meshes} meshes, ${regions} regions`);
  },

  ringCoversTheGrowth() {
    let worst = 1, worstName = '';
    for (const { old, next, widened, canvas, id, part } of allWidened()) {
      if (old.type === 'region') continue;
      const { image, placement } = widened;
      const covered = new Uint8Array(image.width * image.height);
      const points = Array.from({ length: next.uvs.length / 2 }, (_, index) => { const [x, y] = pixelOf(next, index, canvas); return [x - placement.offsetX, y - placement.offsetY]; });
      for (let i = 0; i < next.triangles.length; i += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => points[next.triangles[i + k]]);
        const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if (Math.abs(area) < 1e-9) continue;
        for (let y = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))); y <= Math.min(image.height - 1, Math.ceil(Math.max(a[1], b[1], c[1]))); y += 1) for (let x = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))); x <= Math.min(image.width - 1, Math.ceil(Math.max(a[0], b[0], c[0]))); x += 1) {
          const px = x + 0.5, py = y + 0.5;
          const u = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area, v = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
          if (u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6) covered[y * image.width + x] = 1;
        }
      }
      let need = 0, have = 0;
      for (let index = 0; index < covered.length; index += 1) {
        // The flat growth colour marks what was added.
        if (image.rgba[index * 4] !== 200 || image.rgba[index * 4 + 1] !== 60 || image.rgba[index * 4 + 2] !== 60 || image.rgba[index * 4 + 3] !== 255) continue;
        need += 1; have += covered[index];
      }
      if (need && have / need < worst) { worst = have / need; worstName = `${id}/${part.regionName}`; }
    }
    console.log(`     least covered growth: ${(worst * 100).toFixed(2)} % (${worstName})`);
    assert.ok(worst >= 0.99, `${worstName}: only ${(worst * 100).toFixed(2)} % of the growth is drawn`);
  },

  ringFollowsItsNeighbour() {
    let weighted = 0, chainWeighted = 0, hubWeighted = 0, deformed = 0;
    const setupCache = new WeakMap();
    const setupOf = (doc) => {
      if (!setupCache.has(doc)) setupCache.set(doc, setupWorldTransforms(doc));
      return setupCache.get(doc);
    };
    for (const item of allWidened()) {
      const { old, next, before, after, use, id, part } = item;
      if (old.type === 'region') continue;
      const map = oldIndexes(item), ring = map.flatMap((index, at) => (index < 0 ? [at] : []));
      assert.ok(ring.length, `${id}/${part.regionName}: no ring`);
      const signature = (list) => list.map(([bone, , , weight]) => `${bone}:${weight.toFixed(5)}`).join(' ');
      const hull = Array.from({ length: old.hullLength }, (_, index) => index);
      // Connected old hull vertices (1-hop, or 2-hop via adjacent outer hull vertices for sharp outer corner ears).
      const directNeighbours = new Map(ring.map((at) => [at, new Set(next.triangles.flatMap((_, i) => (i % 3 === 0 && next.triangles.slice(i, i + 3).includes(at) ? next.triangles.slice(i, i + 3).map((v) => map[v]).filter((v) => v >= 0 && hull.includes(v)) : [])))]));
      const neighbours = ring.map((at) => {
        const direct = directNeighbours.get(at);
        if (direct.size > 0) return direct;
        const expanded = new Set();
        for (let i = 0; i < next.triangles.length; i += 3) {
          const tri = next.triangles.slice(i, i + 3);
          if (!tri.includes(at)) continue;
          for (const v of tri) {
            const sub = directNeighbours.get(v);
            if (sub) for (const oldIdx of sub) expanded.add(oldIdx);
          }
        }
        return expanded.size > 0 ? expanded : new Set(hull);
      });
      let chain = null;
      let hubBone = null;
      if (old.vertices.weighted) {
        weighted += 1;
        const extracted = extractMeshBoneChain(before, old, setupOf(before));
        const ikBones = new Set(before.ik.flatMap((ik) => ik.bones));
        if (extracted && extracted.bones.length >= 2 && extracted.weightShare >= 0.85 && !(extracted.bones.length === 2 && extracted.bones.every((b) => ikBones.has(b)))) {
          chain = extracted.bones;
          chainWeighted += 1;
        } else {
          hubBone = meshWeightHub(before, old, before.slots[use.slot].bone, setupOf(before));
          if (hubBone !== null) hubWeighted += 1;
        }
        if (chain) {
          const chainPos = new Map(chain.map((bone, idx) => [bone, idx]));
          ring.forEach((at) => {
            const list = next.vertices.perVertex[at];
            assert.ok(list.length >= 1 && list.length <= 2, `${id}/${part.regionName}: chain ring vertex ${at} has ${list.length} weights`);
            const sum = list.reduce((acc, [, , , w]) => acc + w, 0);
            assert.ok(Math.abs(sum - 1) < 1e-5, `${id}/${part.regionName}: chain ring vertex ${at} weight sum ${sum}`);
            assert.ok(list.every(([bone, x, y, w]) => chainPos.has(bone) && Number.isFinite(x) && Number.isFinite(y) && w > 0), `${id}/${part.regionName}: chain ring vertex ${at} invalid bone/weight`);
            if (list.length === 2) {
              assert.equal(Math.abs(chainPos.get(list[0][0]) - chainPos.get(list[1][0])), 1, `${id}/${part.regionName}: chain ring vertex ${at} blends non-adjacent chain bones`);
            }
          });
        } else if (hubBone !== null) {
          ring.forEach((at) => {
            const list = next.vertices.perVertex[at];
            assert.equal(list.length, 1, `${id}/${part.regionName}: hub ring vertex ${at} binds cleanly to single hub bone`);
            assert.equal(list[0][0], hubBone, `${id}/${part.regionName}: hub ring vertex ${at} binds to hub bone ${hubBone}`);
            assert.ok(Math.abs(list[0][3] - 1) < 1e-5 && Number.isFinite(list[0][1]) && Number.isFinite(list[0][2]));
          });
        } else {
          ring.forEach((at, i) => assert.ok([...neighbours[i]].some((v) => signature(old.vertices.perVertex[v]) === signature(next.vertices.perVertex[at])), `${id}/${part.regionName}: ring vertex ${at} has no neighbour's weights`));
        }
      }
      const a = deformsOf(before, use), b = deformsOf(after, use);
      assert.equal(a.length, b.length);
      a.forEach((frames, timeline) => {
        assert.equal(frames.length, b[timeline].length);
        frames.forEach((frame, f) => {
          const was = offsetsOf(old, frame), now = offsetsOf(next, b[timeline][f]);
          assert.equal(b[timeline][f].time, frame.time); assert.deepEqual(b[timeline][f].curve, frame.curve);
          map.forEach((oldIndex, at) => {
            if (oldIndex >= 0) { was[oldIndex].forEach((value, k) => assert.ok(Math.abs(value - now[at][k]) < 1e-6, `${id}/${part.regionName}: old vertex moves differently`)); return; }
            if (chain || hubBone !== null) {
              assert.equal(now[at].length, next.vertices.perVertex[at].length * 2, `${id}/${part.regionName}: ring vertex ${at} deform length mismatch`);
              assert.ok(now[at].every((value) => Math.abs(value) < 1e-6), `${id}/${part.regionName}: ring vertex ${at} must have zero deform offsets`);
              return;
            }
            const list = neighbours[ring.indexOf(at)];
            assert.ok([...list].some((v) => was[v].length === now[at].length && was[v].every((value, k) => Math.abs(value - now[at][k]) < 1e-6)), `${id}/${part.regionName}: ring vertex ${at} does not move with a neighbour`);
          });
        });
      });
      if (a.length) deformed += 1;
    }
    assert.ok(weighted > 300 && chainWeighted > 150 && hubWeighted >= 5 && deformed > 150, `${weighted} weighted, ${chainWeighted} chain-weighted, ${hubWeighted} hub-weighted, ${deformed} deformed`);
  },

  widenedMeshesHaveZeroSelfIntersectionsAndZeroFlippedTriangles() {
    let checked = 0;
    for (const { old, next, canvas, id, part } of allWidened()) {
      if (old.type === 'region') continue;
      checked += 1;
      const diag = meshGeometryDiagnostics(next, canvas);
      assert.equal(diag.hullSelfIntersections, 0, `${id}/${part.regionName}: hull self-intersections=${diag.hullSelfIntersections}`);
      assert.equal(diag.flippedTriangles, 0, `${id}/${part.regionName}: flipped triangles=${diag.flippedTriangles}`);
    }
    assert.ok(checked > 400, `checked ${checked} meshes`);
  },

  dianWei6017HeadWideningHasZeroSelfIntersectionsAndCleanHubBinding() {
    const skelPath = path.resolve(codeRoot, '..', 'assets', 'templates', 'custom-ca7fa33ecbb2', 'files', 'export', 'attendant_6017.skel.bytes');
    if (!fs.existsSync(skelPath)) return;
    const skelBytes = new Uint8Array(fs.readFileSync(skelPath));
    const origDoc = readSkel(skelBytes);
    const setup0 = setupWorldTransforms(origDoc);
    const touSlot = 17;
    const touOrigMesh = origDoc.skins[0].slots.find((g) => g.slot === touSlot).entries[0].attachment;
    assert.equal(meshWeightHub(origDoc, touOrigMesh, origDoc.slots[touSlot].bone, setup0), 5, '6017典韦 tou detects hub bone 5 (tou)');

    const origTou = makeImage(121, 121, () => [200, 120, 80, 255]);
    const placement = { offsetX: -55, offsetY: -45, width: 205, height: 195 };
    const asymHead = makeImage(placement.width, placement.height, (x, y) => {
      const ox = x + placement.offsetX, oy = y + placement.offsetY;
      const inOrig = ox >= 0 && oy >= 0 && ox < 121 && oy < 121;
      const inPonytail = ((ox - 10) / 45) ** 2 + ((oy + 10) / 32) ** 2 <= 1;
      const inBeard = ((ox - 65) / 68) ** 2 + ((oy - 95) / 50) ** 2 <= 1;
      return inOrig || inPonytail || inBeard ? [40, 40, 45, 255] : [0, 0, 0, 0];
    });

    const wideDoc = readSkel(skelBytes);
    const idle0 = evaluateAnimationPose(wideDoc, 'idle', 0);
    const active = wideDoc.slots.map((s, slot) => ({ slot, attachment: refString(wideDoc, s.attachment) })).filter((x) => x.attachment);
    const canvas = widenInPlace(wideDoc, 'tou', origTou, { image: asymHead, placement }, { animation: 'idle', bones: idle0.bones, active });
    assert.ok(canvas.width <= placement.width + 12 && canvas.height <= placement.height + 12, `canvas stays tight: ${JSON.stringify(canvas)}`);

    const touWide = wideDoc.skins[0].slots.find((g) => g.slot === touSlot).entries[0].attachment;
    const uvDiag = meshGeometryDiagnostics(touWide, canvas);
    assert.equal(uvDiag.hullSelfIntersections, 0, '0 UV hull self-intersections');
    assert.equal(uvDiag.flippedTriangles, 0, '0 UV flipped triangles');

    // Outer ring vertices bind 100% cleanly to head bone 5 (tou) with < 0.1 world-unit Setup drift.
    const sw0 = meshWorldPoints(touOrigMesh, origDoc.slots[touSlot].bone, setup0, null);
    const sw1 = meshWorldPoints(touWide, wideDoc.slots[touSlot].bone, setupWorldTransforms(wideDoc), null);
    assert.equal(countPolygonSelfIntersections(sw1.slice(0, touWide.hullLength)), 0, '0 SetupWorld self-intersections');
    assert.equal(countInvertedTriangles(touWide.triangles, sw1), 0, '0 SetupWorld flipped triangles');
    const [wx0, wy0] = sw0[0], [ux0, uy0] = [touOrigMesh.uvs[0] * 121, touOrigMesh.uvs[1] * 121];
    for (let i = 0; i < touWide.hullLength; i += 1) {
      const pv = touWide.vertices.perVertex[i];
      assert.equal(pv.length, 1);
      assert.equal(pv[0][0], 5);
      assert.ok(Math.abs(pv[0][3] - 1) < 1e-5);
      const ux = touWide.uvs[i * 2] * canvas.width + canvas.offsetX;
      const uy = touWide.uvs[i * 2 + 1] * canvas.height + canvas.offsetY;
      assert.ok(Math.hypot(sw1[i][0] - (wx0 + 0.55 * (ux - ux0)), sw1[i][1] - (wy0 - 0.55 * (uy - uy0))) < 0.15);
    }

    // Plays cleanly across ALL 7 animations with 0 hull self-intersections and byte-exact binary roundtrip!
    const written = writeSkel(wideDoc);
    assert.deepEqual(writeSkel(readSkel(written)), written);
    const ev = createSkeletonEvaluator(wideDoc);
    for (const anim of wideDoc.animations) {
      const dur = skelAnimationDuration(anim);
      for (let step = 0; step <= 10; step += 1) {
        ev.setToSetupPose();
        ev.applyAnimation(anim.name, (dur * step) / 10, false);
        const snap = ev.snapshot();
        const wpts = meshWorldPoints(touWide, wideDoc.slots[touSlot].bone, snap.bones, ev.getDeform(touSlot, 'tou'));
        assert.equal(countPolygonSelfIntersections(wpts.slice(0, touWide.hullLength)), 0, `${anim.name}@${step}: 0 hull SI`);
        assert.ok(wpts.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)));
      }
    }
    const data = skeletonDataOf(written);
    const skeleton = new spine.Skeleton(data);
    for (const anim of data.animations) {
      skeleton.setToSetupPose();
      anim.apply(skeleton, 0, anim.duration * 0.5, false, [], 1, 0, 0);
      skeleton.updateWorldTransform();
    }
  },

  ringStaysNearTheMesh() {
    let worst = 0, worstName = '';
    for (const item of allWidened()) {
      const { old, next, original, canvas, before, after, use, id, part } = item;
      if (old.type === 'region') continue;
      const slotBone = before.slots[use.slot].bone, map = oldIndexes(item);
      const worldPoints = meshSetupWorldPoints(after, next, slotBone), pixels = worldPoints.map((_, index) => pixelOf(next, index, canvas));
      const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
      // World units per picture pixel, from the old triangles.
      const area = ([a, b, c]) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
      let world2 = 0, pixel2 = 0;
      for (let i = 0; i < old.triangles.length; i += 3) { const tri = [0, 1, 2].map((k) => map.indexOf(old.triangles[i + k])); world2 += area(tri.map((v) => worldPoints[v])); pixel2 += area(tri.map((v) => pixels[v])); }
      const scale = Math.sqrt(world2 / pixel2);
      map.forEach((oldIndex, at) => {
        if (oldIndex >= 0) return;
        const nearest = map.flatMap((index, v) => (index >= 0 && index < old.hullLength ? [v] : [])).reduce((best, v) => (distance(pixels[v], pixels[at]) < distance(pixels[best], pixels[at]) ? v : best));
        const ratio = distance(worldPoints[nearest], worldPoints[at]) / (distance(pixels[nearest], pixels[at]) * scale);
        if (Math.max(ratio, 1 / ratio) > worst) { worst = Math.max(ratio, 1 / ratio); worstName = `${id}/${part.regionName}`; }
      });
    }
    assert.ok(worst < 2.5, `${worstName}: a new vertex is ${worst.toFixed(2)} times off`);
    console.log(`     largest stretch of the ring: ${worst.toFixed(2)} (${worstName})`);
  },

  widenedSkeletonRoundTrips() {
    const docs = new Map();
    for (const item of allWidened()) docs.set(item.id, item.after);
    for (const { old, next, canvas, widened, id, part } of allWidened()) {
      const name = `${id}/${part.regionName}`;
      assert.ok(canvas.offsetX <= widened.placement.offsetX && canvas.offsetY <= widened.placement.offsetY && canvas.offsetX + canvas.width >= widened.placement.offsetX + widened.placement.width && canvas.offsetY + canvas.height >= widened.placement.offsetY + widened.placement.height, `${name}: the canvas holds the whole picture`);
      if (old.type === 'region') continue;
      const count = next.uvs.length / 2;
      assert.ok(next.hullLength >= 3 && next.hullLength <= count, name);
      assert.ok(next.triangles.every((index) => index >= 0 && index < count) && next.triangles.length % 3 === 0, name);
      assert.ok(next.uvs.every((value) => value >= -1e-6 && value <= 1 + 1e-6), `${name}: uv outside the picture`);
      assert.equal(next.vertices.weighted ? next.vertices.perVertex.length : next.vertices.xy.length / 2, count, name);
      if (next.nonessential) {
        const { edges } = next.nonessential, pairs = new Set();
        assert.ok(edges.every((value) => value % 2 === 0 && value / 2 < count), name);
        for (let i = 0; i < edges.length; i += 2) pairs.add([edges[i] / 2, edges[i + 1] / 2].sort((a, b) => a - b).join('-'));
        for (let i = 0; i < next.hullLength; i += 1) assert.ok(pairs.has([i, (i + 1) % next.hullLength].sort((a, b) => a - b).join('-')), `${name}: the outline is not in the edges`);
      }
    }
    for (const [id, doc] of docs) {
      const bytes = writeSkel(doc);
      assert.deepEqual(writeSkel(readSkel(bytes)), bytes, id);
      const data = skeletonDataOf(bytes), skeleton = new spine.Skeleton(data);
      for (const animation of data.animations) { skeleton.setToSetupPose(); animation.apply(skeleton, 0, animation.duration / 2, false, [], 1, 0, 0); skeleton.updateWorldTransform(); }
    }
  },

  canvasStaysTight() {
    let worst = 0, worstName = '';
    for (const { original, canvas, widened: { placement }, id, part } of allWidened()) {
      const over = Math.max(placement.offsetX - canvas.offsetX, placement.offsetY - canvas.offsetY, canvas.offsetX + canvas.width - placement.offsetX - placement.width, canvas.offsetY + canvas.height - placement.offsetY - placement.height) / growthOf(original);
      if (over > worst) { worst = over; worstName = `${id}/${part.regionName}`; }
    }
    console.log(`     canvas past the picture: ${worst.toFixed(2)} of the growth (${worstName})`);
    assert.ok(worst < 1.1, `${worstName}: the atlas picture is ${worst.toFixed(2)} growths larger than it needs to be`);
  },

  onlyTheGrownSideGetsVertices() {
    const { skel, images } = templateOf('205张让'), original = images.get('shen');
    const doc = readSkel(skel), full = readSkel(skel);
    const use = partUses(doc, 'shen')[0], before = meshOf(doc, use).uvs.length;
    widenInPlace(doc, 'shen', original, grown(original, 20, (x) => x < original.width * 0.2));
    widenInPlace(full, 'shen', original, grown(original, 20));
    const added = meshOf(doc, use).uvs.length - before, addedAll = meshOf(full, use).uvs.length - before;
    assert.ok(added > 0 && added < addedAll, `${added} of ${addedAll}`);
  },

  everyUseOfASharedPartChanges() {
    let shared = 0;
    for (const id of listDistTemplateIds()) {
      const { skel, parts, images } = templateOf(id), before = readSkel(skel);
      for (const part of parts) {
        const uses = partUses(before, part.regionName);
        if (uses.length < 2) continue;
        shared += 1;
        const after = readSkel(skel), original = images.get(part.regionName);
        widenInPlace(after, part.regionName, original, grown(original, growthOf(original)));
        for (const use of uses) assert.notDeepEqual(meshOf(after, use), meshOf(before, use), `${id}/${part.regionName} in slot ${use.slot}`);
      }
    }
    assert.ok(shared > 20, `${shared} shared parts`);
  },

  partWithoutAnyUseIsRefused() {
    const { skel, images } = templateOf('205张让');
    assert.throws(() => widenInPlace(readSkel(skel), 'no-such-part', images.get('shen'), grown(images.get('shen'), 10)), /RESKIN_WIDEN_UNSUPPORTED/);
  },

  regionBoxGrowsAroundTheSamePicture() {
    let checked = 0;
    for (const { old, next, original, canvas, before, use, id, part } of allWidened()) {
      if (old.type !== 'region') continue;
      checked += 1;
      const bone = setupWorldTransforms(before)[before.slots[use.slot].bone];
      // Where a picture pixel lands in the world, through a region attachment showing `box` pixels.
      const place = (region, box, x, y) => {
        const lx = ((x - box.offsetX) / box.width - 0.5) * region.width * region.scaleX, ly = (0.5 - (y - box.offsetY) / box.height) * region.height * region.scaleY;
        const r = region.rotation * Math.PI / 180, wx = region.x + lx * Math.cos(r) - ly * Math.sin(r), wy = region.y + lx * Math.sin(r) + ly * Math.cos(r);
        return [bone.a * wx + bone.b * wy + bone.worldX, bone.c * wx + bone.d * wy + bone.worldY];
      };
      for (const [x, y] of [[0, 0], [original.width, 0], [3, original.height]]) {
        const a = place(old, { width: original.width, height: original.height, offsetX: 0, offsetY: 0 }, x, y), b = place(next, canvas, x, y);
        assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-2, `${id}/${part.regionName}: ${a} → ${b}`);
      }
    }
    assert.ok(checked > 80, `${checked}`);
  },

  facesHandsAndFeetNeverWiden() {
    for (const [id, names] of Object.entries({ '205张让': ['tou', 'yshou', 'zshou2', 'zuojiao', 'fa2'], '6028吕布': ['00bu_01', '00z_39', 'youshou_c'], '主角1': ['cemian', 'biao1', 'z_shou_01'], '6013孙尚香': ['xiabizhedang', 'lian'], '506魔神张角': ['sho1', 'youjiao'] })) for (const name of names) assert.equal(canWiden(id, name), false, `${id}/${name}`);
    for (const [id, names] of Object.entries({ '205张让': ['qun2', 'yxiaobi', 'shen', 'zdatui'], '217双刀兵': ['youjiao', 'zuojiao', 'xiabai'], '6020貂蝉': ['youxiaobi', 'xiabai_b'], '501魔神诸葛亮': ['z_jiao1', 'z_youxiu21'] })) for (const name of names) assert.equal(canWiden(id, name), true, `${id}/${name}`);
    // A template nobody has looked at yet goes by the names.
    assert.deepEqual(['tou', 'z_lian', 'zuoshou', 'youjiao', 'huzi1', 'xiuzi', 'qunzi', 'datui'].map((name) => canWiden('新模板', name)), [false, false, false, false, false, true, true, true]);
    for (const id of listDistTemplateIds()) {
      const names = templateOf(id).parts.map((part) => part.regionName), kept = names.filter((name) => !canWiden(id, name));
      assert.ok(kept.length >= 3 && kept.length < names.length * 0.6, `${id}: ${kept.length} of ${names.length} parts stay`);
    }
  },

  poseMapsMatchTheRenderedTemplate() {
    let slots = 0;
    for (const id of listDistTemplateIds()) {
      const { doc, frame, images } = posedTemplate(id);
      for (const { slot, regionName, toGuide } of poseMaps(doc, frame, images)) {
        const image = images.get(regionName);
        let hit = 0, all = 0;
        for (let y = 1; y < image.height; y += 5) for (let x = 1; x < image.width; x += 5) {
          if (image.rgba[(y * image.width + x) * 4 + 3] < 200) continue;
          const [gx, gy] = toGuide(x + 0.5, y + 0.5).map(Math.floor);
          all += 1;
          // Something is drawn there (often another part in front of it).
          if (gx >= 0 && gy >= 0 && gx < 1024 && gy < 1024 && frame.guide.rgba[(gy * 1024 + gx) * 4 + 3] >= 100) hit += 1;
        }
        if (all < 20) continue;
        slots += 1;
        assert.ok(hit / all >= 0.97, `${id}/${regionName} in slot ${slot}: ${(100 * hit / all).toFixed(1)} %`);
      }
    }
    assert.ok(slots > 300, `${slots}`);
  },

  unchangedPoseWidensNothing() {
    for (const id of listDistTemplateIds()) {
      const posed = posedTemplate(id), found = growthFor(posed, poseImage(solidAt(posed.frame), recoloured(posed.frame)));
      assert.equal(found.reason, 'none-needed', `${id}: ${[...found.parts.keys()]}`);
      assert.equal(found.parts.size, 0);
    }
  },

  shiftedAndScaledPoseIsAligned() {
    for (const [id, scale, dx, dy] of [['205张让', 1.04, 14, -9], ['6018董卓', 0.95, -20, 11], ['6020貂蝉', 0.98, 6, 18],
      // Drawn smaller and in the middle of the picture instead of where the template stands.
      ['205张让', 0.85, 190, 25], ['6025关羽', 1.2, 60, 40]]) {
      const posed = posedTemplate(id), solid = solidAt(posed.frame), colour = recoloured(posed.frame);
      const back = (x, y) => [Math.round((x + 0.5 - 512 - dx) / scale + 512 - 0.5), Math.round((y + 0.5 - 512 - dy) / scale + 512 - 0.5)];
      const found = growthFor(posed, poseImage((x, y) => solid(...back(x, y)), (x, y) => colour(...back(x, y))));
      for (const [x, y] of [[300, 200], [700, 200], [500, 900]]) {
        const want = [(x - 512) * scale + 512 + dx, (y - 512) * scale + 512 + dy], got = found.alignment.toPose(x, y);
        assert.ok(Math.hypot(want[0] - got[0], want[1] - got[1]) < 2.5, `${id} at ${x},${y}: ${got} instead of ${want}`);
      }
      assert.equal(found.reason, 'none-needed', `${id}: ${[...found.parts.keys()]}`);
    }
  },

  widerRobeGoesToTheRobeParts() {
    const shares = [];
    for (const id of listDistTemplateIds()) {
      const posed = posedTemplate(id), { image, added } = widerPose(posed, 24, 0.45, 0.8);
      const found = growthFor(posed, image);
      if (process.env.SHOW) console.log(`     ${id}: ${found.reason} ${[...found.parts].map(([name, part]) => `${name} ${posed.images.get(name).width}x${posed.images.get(name).height}→${part.image.width}x${part.image.height}`).join(', ')}`);
      assert.equal(found.reason, 'ok', id);
      for (const name of found.parts.keys()) assert.ok(canWiden(id, name), `${id}/${name}`);
      const after = renderWidened(posed, found.parts).guide, before = posed.frame.guide;
      let wanted = 0, drawn = 0, stray = 0;
      for (let at = 0; at < added.length; at += 1) {
        const isNew = after.rgba[at * 4 + 3] >= 128 && before.rgba[at * 4 + 3] < 128;
        if (added[at]) { wanted += 1; if (after.rgba[at * 4 + 3] >= 128) drawn += 1; } else if (isNew) stray += 1;
      }
      if (process.env.SHOW) console.log(`       drawn ${(100 * drawn / wanted).toFixed(1)} %, stray ${(100 * stray / wanted).toFixed(1)} %`);
      shares.push(drawn / wanted);
      // Between thin strands of hair a wide robe cannot all be given to someone.
      assert.ok(drawn / wanted >= 0.65, `${id}: only ${(100 * drawn / wanted).toFixed(1)} % of the wider robe is drawn`);
      assert.ok(stray / wanted < 0.2, `${id}: ${(100 * stray / wanted).toFixed(1)} % drawn outside it`);
    }
    const average = shares.reduce((sum, share) => sum + share, 0) / shares.length;
    console.log(`     drawn on average: ${(100 * average).toFixed(1)} %`);
    assert.ok(average >= 0.85, `${average}`);
  },

  growthTakesThePoseColours() {
    const posed = posedTemplate('205张让'), found = growthFor(posed, widerPose(posed, 24, 0.45, 0.8).image);
    let robe = 0, other = 0;
    for (const [name, { image, placement }] of found.parts) {
      const original = posed.images.get(name);
      for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
        const ox = x + placement.offsetX, oy = y + placement.offsetY, at = (y * image.width + x) * 4;
        if (image.rgba[at + 3] < 255 || (ox >= 0 && oy >= 0 && ox < original.width && oy < original.height && original.rgba[(oy * original.width + ox) * 4 + 3])) continue;
        // The template's dark outline may bleed in right next to it; never the green background.
        assert.ok(!(image.rgba[at + 1] > image.rgba[at] + 40 && image.rgba[at + 1] > image.rgba[at + 2] + 40), `${name} at ${x},${y}: background green`);
        if (Math.abs(image.rgba[at] - ROBE[0]) < 30 && Math.abs(image.rgba[at + 1] - ROBE[1]) < 30 && Math.abs(image.rgba[at + 2] - ROBE[2]) < 30) robe += 1; else other += 1;
      }
    }
    assert.ok(robe > 500 && robe > other * 4, `${robe} robe-coloured, ${other} other`);
  },

  originalPictureIsKeptInsideTheWiderOne() {
    const posed = posedTemplate('205张让'), found = growthFor(posed, widerPose(posed, 24, 0.45, 0.8).image);
    for (const [name, { image, placement }] of found.parts) {
      const original = posed.images.get(name);
      assert.ok(placement.offsetX <= 0 && placement.offsetY <= 0 && placement.offsetX + placement.width >= original.width && placement.offsetY + placement.height >= original.height && placement.width === image.width && placement.height === image.height, name);
      for (let y = 0; y < original.height; y += 1) for (let x = 0; x < original.width; x += 1) {
        const from = (y * original.width + x) * 4; if (original.rgba[from + 3] !== 255) continue;
        const to = ((y - placement.offsetY) * image.width + x - placement.offsetX) * 4;
        for (let k = 0; k < 4; k += 1) assert.equal(image.rgba[to + k], original.rgba[from + k], name);
      }
    }
  },

  growthStopsAtTheLimit() {
    const posed = posedTemplate('205张让'), found = growthFor(posed, widerPose(posed, 200, 0.45, 0.8).image);
    assert.equal(found.reason, 'ok');
    for (const [name, { placement }] of found.parts) {
      const { width, height } = posed.images.get(name), limit = 0.35 * Math.sqrt(width * height) + 3;
      const out = Math.max(-placement.offsetX, -placement.offsetY, placement.offsetX + placement.width - width, placement.offsetY + placement.height - height);
      assert.ok(out <= limit, `${name}: ${out} px out, limit ${limit.toFixed(1)}`);
    }
  },

  groundShadowAndUnevenBackgroundGrowNothing() {
    for (const id of ['205张让', '6025关羽', '6018董卓']) {
      const posed = posedTemplate(id), solid = solidAt(posed.frame), colour = recoloured(posed.frame);
      let left = 1024, right = 0, bottom = 0;
      for (let y = 0; y < 1024; y += 1) for (let x = 0; x < 1024; x += 1) if (solid(x, y)) { left = Math.min(left, x); right = Math.max(right, x); bottom = Math.max(bottom, y); }
      const cx = (left + right) / 2, rx = (right - left) * 0.6, shadow = (x, y) => ((x - cx) / rx) ** 2 + ((y - bottom + 12) / 46) ** 2 < 1;
      for (const [what, light] of [['shadow', (x, y) => (shadow(x, y) ? 0.5 : 1)], ['vignette', (x, y) => 1 - 0.45 * Math.min(1, Math.hypot(x - 512, y - 512) / 700)], ['glow', (x, y) => (Math.hypot(x - cx, y - 500) < 420 ? 1.16 : 1)]]) {
        const found = growthFor(posed, makeImage(1024, 1024, (x, y) => (solid(x, y) ? [...colour(x, y), 255] : [...BACKGROUND.map((value) => Math.min(255, Math.round(value * light(x, y)))), 255])));
        assert.equal(found.reason, 'none-needed', `${id} with a ${what}: ${[...found.parts.keys()]}`);
      }
    }
  },

  framedOrStretchedPoseIsAMismatch() {
    const posed = posedTemplate('6025关羽'), solid = solidAt(posed.frame), colour = recoloured(posed.frame);
    const framed = makeImage(1024, 1024, (x, y) => (x < 12 || y < 12 || x >= 1012 || y >= 1012 ? [255, 255, 255, 255] : solid(x, y) ? [...colour(x, y), 255] : [...BACKGROUND, 255]));
    assert.equal(growthFor(posed, framed).reason, 'pose-mismatch', 'a white frame around the picture');
    // The model answered with a wide picture: its character sits in the middle, unstretched.
    const wide = makeImage(1536, 1024, (x, y) => (solid(x - 256, y) ? [...colour(x - 256, y), 255] : [...BACKGROUND, 255]));
    const found = growthFor(posed, wide);
    assert.equal(found.reason, 'pose-mismatch', 'a picture of another shape'); assert.equal(found.parts.size, 0);
    // The same square picture at another size is fine.
    const large = makeImage(2048, 2048, (x, y) => (solid(x >> 1, y >> 1) ? [...colour(x >> 1, y >> 1), 255] : [...BACKGROUND, 255]));
    assert.equal(growthFor(posed, large).reason, 'none-needed');
  },

  mismatchedPoseWidensNothing() {
    const posed = posedTemplate('205张让');
    const small = (frame) => (x, y) => solidAt(frame)(Math.round((x - 512) * 3 + 512), Math.round((y - 512) * 3 + 512));
    const images = [poseImage(small(posed.frame), () => [200, 40, 40]), poseImage((x, y) => x > 900 && y > 900, () => [200, 40, 40]), poseImage(() => false, () => [0, 0, 0]), poseImage((x, y) => solidAt(posed.frame)(y, x), () => [200, 40, 40])];
    for (const [index, image] of images.entries()) {
      const found = growthFor(posed, image);
      assert.equal(found.reason, 'pose-mismatch', `picture ${index}`); assert.equal(found.parts.size, 0);
    }
  },

  severalRegionsRepackTogether() {
    const loaded = loadDistTemplate('205张让'), page = loaded.loadPagePma(), text = new TextDecoder().decode(loaded.readBytes(loaded.runtime.atlasPath));
    const before = parseAtlasText(text), colour = (n) => makeImage(90 + n * 7, 120 + n * 5, () => [n, 0, 0, 255]);
    const names = ['shen', 'qun2', 'qun4', 'yxiaobi', 'zxiaobi'], replace = names.map((name, index) => ({ name, image: colour(index + 1) }));
    const result = repackAtlas({ doc: before, pagesPma: [page], replace });
    const rects = result.doc.pages.map((entry) => entry.regions.map((region) => ({ ...region, page: entry.name })));
    for (const [index, list] of rects.entries()) {
      assert.ok(result.pagesPma[index].width <= ATLAS_MAX_SIDE && result.pagesPma[index].height <= ATLAS_MAX_SIDE);
      for (const a of list) {
        assert.ok(a.x + a.packedWidth <= result.pagesPma[index].width && a.y + a.packedHeight <= result.pagesPma[index].height, a.name);
        for (const b of list) if (a.name !== b.name) assert.ok(a.x + a.packedWidth <= b.x || b.x + b.packedWidth <= a.x || a.y + a.packedHeight <= b.y || b.y + b.packedHeight <= a.y, `${a.name} lies on ${b.name}`);
      }
    }
    for (const { name, image } of replace) {
      const found = rects.flatMap((list, index) => list.filter((region) => region.name === name).map((region) => ({ region, index })));
      assert.equal(found.length, 1, name);
      const { region, index } = found[0];
      assert.ok(samePixels(readRect(result.pagesPma[index], region.x, region.y, region.packedWidth, region.packedHeight), image), name);
    }
    for (const region of before.pages[0].regions) if (!names.includes(region.name)) {
      const now = result.doc.pages[0].regions.find((entry) => entry.name === region.name);
      assert.deepEqual(now, region);
      assert.ok(samePixels(readRect(result.pagesPma[0], region.x, region.y, region.packedWidth, region.packedHeight), readRect(page, region.x, region.y, region.packedWidth, region.packedHeight)), region.name);
    }
    assert.equal(writeAtlasText(repackAtlas({ doc: before, pagesPma: [page], replace: [] }).doc), text, 'nothing to replace changes nothing');
    // Too much for one page: the rest goes on another, not on one page each.
    const many = repackAtlas({ doc: before, pagesPma: [page], replace: names.map((name) => ({ name, image: makeImage(1100, 900, () => [9, 9, 9, 255]) })) });
    assert.ok(many.doc.pages.length >= 2 && many.doc.pages.length <= 4, `${many.doc.pages.length} pages`);
    assert.equal(new Set(many.doc.pages.map((entry) => entry.name)).size, many.doc.pages.length);
  },

  widenedSheetShowsTheWiderPiece() {
    const { found, prepared } = widenedRun('205张让');
    assert.ok(found.parts.size >= 4);
    for (const plan of prepared.sheets) for (const slot of plan.slots) {
      const widened = found.parts.get(slot.regionName), size = widened?.image ?? prepared.templateOriginals.get(slot.regionName);
      assert.ok(Math.abs(slot.width - size.width * plan.scale) <= 1 && Math.abs(slot.height - size.height * plan.scale) <= 1, slot.regionName);
      if (!widened) continue;
      // Every pixel the picture gained is painted on the sheet, not background.
      const shown = readRect(prepared.sheetImages[plan.sheetIndex], slot.x, slot.y, slot.width, slot.height), laid = laidOutOriginal(prepared, slot.regionName);
      let gained = 0, painted = 0;
      for (let y = 0; y < widened.image.height; y += 1) for (let x = 0; x < widened.image.width; x += 1) {
        const at = (y * widened.image.width + x) * 4;
        if (widened.image.rgba[at + 3] !== 255 || laid.rgba[at + 3]) continue;
        gained += 1;
        const sx = Math.min(slot.width - 1, Math.floor((x + 0.5) * slot.width / widened.image.width)), sy = Math.min(slot.height - 1, Math.floor((y + 0.5) * slot.height / widened.image.height));
        if (channelDistance(shown.rgba, (sy * slot.width + sx) * 4, parseHexColor(plan.backgroundColor)) > 48) painted += 1;
      }
      assert.ok(gained > 10 && painted / gained > 0.95, `${slot.regionName}: ${painted} of ${gained} gained pixels are on the sheet`);
    }
  },

  cutPartKeepsTheWiderOutline() {
    const { found, versions } = widenedRun('205张让');
    for (const [name, { image }] of found.parts) {
      const version = versions.get(name);
      assert.ok(version && !version.suspect, name);
      assert.deepEqual([version.image.width, version.image.height], [image.width, image.height], name);
      let solid = 0, kept = 0;
      for (let at = 3; at < image.rgba.length; at += 4) if (image.rgba[at] === 255) { solid += 1; if (version.image.rgba[at] === 255) kept += 1; }
      assert.ok(kept / solid > 0.98, `${name}: ${(100 * kept / solid).toFixed(1)} %`);
    }
  },

  templateOriginalSitsInsideTheWiderSlot() {
    const { found, prepared } = widenedRun('205张让');
    for (const [name, { image, placement }] of found.parts) {
      const laid = laidOutOriginal(prepared, name), original = prepared.templateOriginals.get(name);
      assert.deepEqual([laid.width, laid.height], [image.width, image.height]);
      assert.ok(samePixels(readRect(laid, -placement.offsetX, -placement.offsetY, original.width, original.height), original), name);
      assert.ok(!samePixels(laid, image), `${name}: the template's own picture has no added cloth`);
    }
    assert.equal(laidOutOriginal(prepared, 'tou'), prepared.originals.get('tou'), 'a part that did not grow is shown as it is');
  },

  widenedPartsAndWeaponTogether() {
    const { posed, found, pagePma, prepared, versions, atlasText } = widenedRun('6028吕布');
    const target = RESKIN_PRESETS['6028吕布'].weapon.target, weaponOriginal = prepared.originals.get(target.regionName), plan = planWeaponCanvas(target.regionName, weaponOriginal, '#22cc44');
    const extracted = extractWeapon(plan, fakeRepaintWeapon(plan, weaponOriginal));
    const widened = [...found.parts].map(([regionName, part]) => ({ regionName, original: prepared.templateOriginals.get(regionName), widened: part, image: versions.get(regionName).image }));
    const output = buildShapedOutput({ skelBytes: posed.skel, atlasText, pagesPma: [pagePma], idle: posed.frame, widened, weapon: { target, original: weaponOriginal, image: extracted.image, placement: extracted.placement } });
    assert.equal(output.pagesPma.length, parseAtlasText(output.atlasText).pages.length);
    // Everything else in the atlas is untouched.
    const changed = new Set([target.regionName, ...found.parts.keys()]), before = parseAtlasText(atlasText).pages[0], after = parseAtlasText(output.atlasText).pages[0];
    for (const region of before.regions) if (!changed.has(region.name)) {
      assert.deepEqual(after.regions.find((entry) => entry.name === region.name), region);
      assert.ok(samePixels(readRect(output.pagesPma[0].image, region.x, region.y, region.packedWidth, region.packedHeight), readRect(pagePma, region.x, region.y, region.packedWidth, region.packedHeight)), region.name);
    }
    // Drawn from what the download holds: the robe is as wide as the pose image asked for, and the weapon is there.
    const images = new Map(posed.all);
    for (const name of changed) images.set(name, fromAtlas(output, name));
    const shown = renderIdle(output.skeleton, images, { hiddenSlots: posed.hiddenSlots, view: posed.frame.worldToImage }).guide, { added } = widerPose(posed, 24, 0.45, 0.8);
    let wanted = 0, drawn = 0;
    for (let at = 0; at < added.length; at += 1) if (added[at]) { wanted += 1; if (shown.rgba[at * 4 + 3] >= 128) drawn += 1; }
    assert.ok(drawn / wanted > 0.85, `${(100 * drawn / wanted).toFixed(1)} %`);
    const withWeapon = renderIdle(output.skeleton, images, { view: posed.frame.worldToImage });
    assert.ok(withWeapon.active.some((entry) => posed.hiddenSlots.includes(entry.slot)), 'the weapon is drawn');
  },

  nothingToWidenKeepsTheSkeletonBytes() {
    const { posed, pagePma, atlasText } = widenedRun('205张让');
    const output = buildShapedOutput({ skelBytes: posed.skel, atlasText, pagesPma: [pagePma], widened: [], weapon: null });
    assert.ok(Buffer.from(output.skeleton).equals(Buffer.from(posed.skel))); assert.equal(output.atlasText, atlasText); assert.ok(samePixels(output.pagesPma[0].image, pagePma));
  },

  everyTemplateHasAHead() {
    for (const id of listDistTemplateIds()) {
      const posed = posedTemplate(id), shown = new Set(shownRegions(posed.doc, posed.frame).values()), names = [...posed.images.keys()];
      assert.ok(names.some((name) => isHead(id, name) && shown.has(name)), `${id}: no head in the idle pose`);
      for (const name of names) {
        if (isHead(id, name)) assert.ok(!canWiden(id, name) && !isOrnament(id, name), `${id}/${name}`);
      }
      // What hangs from the head's bone is hair, headgear, beards and earrings on every template: never the body.
      const regions = shownRegions(posed.doc, posed.frame), onHead = [...slotsOnHead(posed.doc, regions, (name) => isHead(id, name))].map((slot) => regions.get(slot));
      for (const name of onHead) assert.ok(!/shou|sho\d|jiao|tui|bi\d?$|shen|qun|yao|jianjia|jia\d/u.test(name), `${id}/${name} on the head`);
      for (const name of shown) if (isOrnament(id, name)) assert.ok(onHead.includes(name), `${id}/${name}`);
    }
    assert.deepEqual(['tou', 'z_lian', 'huzi1', 'zuoshou', 'shenti'].map((name) => isHead('新模板', name)), [true, true, false, false, false]);
  },

  headsGetRoomOnTheSheet() {
    const posed = posedTemplate('205张让'), loaded = loadDistTemplate('205张让');
    const prepared = prepareReskin({ template: posed.template, pagePma: loaded.loadPagePma(), originals: loaded.loadOriginals(), heads: true });
    const original = prepared.templateOriginals.get('tou'), placement = headPlacement(original);
    assert.deepEqual([...prepared.heads], [['tou', placement]]);
    assert.ok(-placement.offsetX >= 0.2 * original.height && placement.width === original.width - 2 * placement.offsetX && placement.height === original.height - 2 * placement.offsetY);
    const plan = prepared.sheets.find((sheet) => sheet.slots.some((slot) => slot.regionName === 'tou')), slot = plan.slots.find((entry) => entry.regionName === 'tou');
    assert.ok(Math.abs(slot.width - placement.width * plan.scale) <= 1 && Math.abs(slot.height - placement.height * plan.scale) <= 1);
    assert.ok(samePixels(readRect(laidOutOriginal(prepared, 'tou'), -placement.offsetX, -placement.offsetY, original.width, original.height), original));
    // The page states the number of requests before anything is laid out, from the same sizes.
    assert.deepEqual(sheetSizes(posed.template).find((size) => size.regionName === 'tou'), { regionName: 'tou', width: placement.width, height: placement.height, weapon: false });
    assert.equal(prepareReskin({ template: posed.template, pagePma: loaded.loadPagePma(), originals: loaded.loadOriginals() }).heads.size, 0, 'requests made before have no room');
  },

  headIsCutByTheOutlineTheModelDrew() {
    const shares = [];
    for (const id of listDistTemplateIds()) {
      const posed = posedTemplate(id), loaded = loadDistTemplate(id), { image: pose, tuft } = newHeadPose(posed), found = growthFor(posed, pose);
      assert.ok(found.heads.size >= 1, `${id}: ${found.reason}`);
      const prepared = prepareReskin({ template: posed.template, pagePma: loaded.loadPagePma(), originals: loaded.loadOriginals(), heads: true, widened: found.parts, pictures: found.heads });
      const pictures = sheetPictures(prepared), versions = new Map();
      prepared.sheets.forEach((plan, index) => { for (const part of cutRequest(plan, fakeRepaintSheet(prepared.sheetImages[index], plan.backgroundColor, 0), prepared.originals, prepared.heads, prepared.pictures).parts) versions.set(part.regionName, part); });
      const widened = [];
      for (const name of found.heads.keys()) {
        const version = versions.get(name), placement = prepared.heads.get(name), original = prepared.templateOriginals.get(name);
        assert.ok(pictures.get(name).width > placement.width, `${id}/${name}: shown at the pose image's own detail`);
        assert.deepEqual([version.image.width, version.image.height], [placement.width, placement.height], `${id}/${name}`);
        assert.ok(!version.suspect, `${id}/${name}: overlap ${version.overlap.toFixed(2)}`);
        let outside = 0, templateColours = 0, opaque = 0;
        for (let y = 0; y < placement.height; y += 1) for (let x = 0; x < placement.width; x += 1) {
          const at = (y * placement.width + x) * 4; if (version.image.rgba[at + 3] < 200) continue;
          opaque += 1;
          const ox = x + placement.offsetX, oy = y + placement.offsetY;
          if (ox < 0 || oy < 0 || ox >= original.width || oy >= original.height || original.rgba[(oy * original.width + ox) * 4 + 3] < 20) outside += 1;
          if (![HAIR, SKIN].some((colour) => Math.max(...colour.map((value, k) => Math.abs(value - version.image.rgba[at + k]))) < 70)) templateColours += 1;
        }
        if (tuft.reduce((sum, bit) => sum + bit, 0) >= 200) assert.ok(outside > 0.01 * opaque, `${id}/${name}: the tuft is cut off (${outside} of ${opaque})`);
        // Loose hair in front of the head is shown on it in its own new colours.
        assert.ok(templateColours < 0.35 * opaque, `${id}/${name}: ${templateColours} of ${opaque} pixels are not the new head's`);
        widened.push({ regionName: name, original, widened: { image: version.image, placement }, image: version.image });
      }
      const output = buildShapedOutput({ skelBytes: posed.skel, atlasText: new TextDecoder().decode(loaded.readBytes(loaded.runtime.atlasPath)), pagesPma: [loaded.loadPagePma()], widened, idle: posed.frame });
      const images = new Map(posed.all); for (const { regionName } of widened) images.set(regionName, fromAtlas(output, regionName));
      const shown = renderIdle(output.skeleton, images, { hiddenSlots: posed.hiddenSlots, view: posed.frame.worldToImage }).guide;
      let wanted = 0, drawn = 0;
      for (let at = 0; at < tuft.length; at += 1) if (tuft[at]) { wanted += 1; if (shown.rgba[at * 4 + 3] >= 128) drawn += 1; }
      if (process.env.SHOW) console.log(`     ${id}: ${[...found.heads.keys()]} tuft drawn ${(100 * drawn / wanted).toFixed(1)} %`);
      if (wanted < 200) continue; // a head with other hair all around it
      shares.push(drawn / wanted);
      // Where shoulder armour or loose hair stands right next to the head, part of the tuft is theirs.
      assert.ok(drawn / wanted > 0.35, `${id}: only ${(100 * drawn / wanted).toFixed(1)} % of the tuft is drawn`);
    }
    const average = shares.reduce((sum, share) => sum + share, 0) / shares.length;
    console.log(`     hair out of the old outline drawn on average: ${(100 * average).toFixed(1)} %`);
    assert.ok(average > 0.75, `${average}`);
  },

  smallerHeadLosesTheOldOutline() {
    // The new head has no topknot: nothing of the template's stays.
    const posed = posedTemplate('205张让'), loaded = loadDistTemplate('205张让');
    const prepared = prepareReskin({ template: posed.template, pagePma: loaded.loadPagePma(), originals: loaded.loadOriginals(), heads: true });
    const plan = prepared.sheets.find((sheet) => sheet.slots.some((slot) => slot.regionName === 'tou')), slot = plan.slots.find((entry) => entry.regionName === 'tou');
    const background = parseHexColor(plan.backgroundColor), cx = slot.x + slot.width / 2, cy = slot.y + slot.height * 0.6, r = slot.width * 0.28;
    const result = makeImage(plan.width, plan.height, (x, y) => (Math.hypot(x - cx, y - cy) < r ? [...SKIN, 255] : [...background, 255]));
    const { image } = cutRequest(plan, result, prepared.originals, prepared.heads).parts.find((part) => part.regionName === 'tou');
    const alphaAt = (fx, fy) => image.rgba[(Math.floor(fy * image.height) * image.width + Math.floor(fx * image.width)) * 4 + 3];
    assert.equal(alphaAt(0.5, 0.6), 255); assert.equal(alphaAt(0.5, 0.2), 0, 'no topknot'); assert.equal(alphaAt(0.1, 0.6), 0, 'no hair beside the face');
  },

  everyTemplateHeadIsMeasured() {
    for (const id of listDistTemplateIds()) {
      const { doc, images } = posedTemplate(id);
      for (const [name, original] of images) if (isHead(id, name)) {
        const gauge = headGauge(id, doc, name, original);
        assert.ok(gauge, `${id}/${name}`);
        assert.ok(gauge.skull > 0.12 * original.height && gauge.skull < 0.4 * original.height, `${id}/${name}: skull ${gauge.skull.toFixed(1)} of ${original.height}`);
        // The template's own head is right by definition, cut out as it is or with room around it.
        const placement = headPlacement(original);
        assert.equal(fitHead(layInto(original, placement), placement, gauge), null, `${id}/${name}`);
      }
    }
    assert.equal(headGauge('205张让', posedTemplate('205张让').doc, 'no-such-part', posedTemplate('205张让').images.get('tou')), null);
  },

  smallHeadIsEnlargedOntoTheNeck() {
    // As on the latest real run: the head a quarter too small, its chin well above the neck.
    for (const id of listDistTemplateIds()) {
      const { doc, frame, images } = posedTemplate(id), map = poseMaps(doc, frame, images).find((entry) => isHead(id, entry.regionName)), original = images.get(map.regionName), gauge = headGauge(id, doc, map.regionName, original);
      const placement = headPlacement(original), whole = layInto(original, placement), small = placeHeadInBox(whole, placement, { scale: 0.75, dx: 0.25 * gauge.chin[0] + 0.1 * gauge.skull, dy: 0.25 * gauge.chin[1] - 0.8 * gauge.skull });
      const fit = fitHead(small, placement, gauge), a = largestCircle(original);
      // Some templates' heads are so hairy that three quarters of them could still be a right-sized one.
      if (!fit || fit.scale === 1) { assert.ok(0.75 * a.radius > 0.9 * gauge.radius, `${id}: not enlarged`); continue; }
      const placed = placeHead(small, placement, fit), b = largestCircle(placed.image), size = b.radius / a.radius, up = (b.y + placed.placement.offsetY - a.y) / gauge.skull, aside = (b.x + placed.placement.offsetX - a.x) / gauge.skull;
      if (process.env.SHOW) console.log(`     ${id}: scale ${fit.scale.toFixed(2)} size ${size.toFixed(2)} off by ${aside.toFixed(2)}, ${up.toFixed(2)} skulls`);
      assert.ok(size > 0.8 && size < 1.1, `${id}: size ${size.toFixed(2)}`);
      // Under a beard the place of the chin is a guess.
      assert.ok(Math.abs(up) < 0.8 && Math.abs(aside) < 0.6, `${id}: off by ${aside.toFixed(2)}, ${up.toFixed(2)} skulls`);
    }
  },

  newHeadsChinLandsOnTheNeck() {
    const { doc, images } = posedTemplate('205张让'), original = images.get('tou'), gauge = headGauge('205张让', doc, 'tou', original), placement = headPlacement(original);
    // A drawn head: hair, a face with a chin, an outline. `size` in skulls, chin at `chinY`, with a beard or not.
    const head = (size, chinX, chinY, { beard = false, skin = FACE } = {}) => makeImage(placement.width, placement.height, (x, y) => {
      const px = x + placement.offsetX + 0.5, py = y + placement.offsetY + 0.5, u = size * gauge.skull, d = Math.hypot(px - (chinX - 0.35 * u), py - (chinY - 1.55 * u)), f = Math.hypot((px - (chinX - 0.1 * u)) / 0.95, py - (chinY - 0.95 * u));
      if (f < 0.95 * u - 2) return [...skin, 255];
      if (f < 0.95 * u) return [20, 15, 15, 255];
      if (d < 1.4 * u) return [...HAIR, 255];
      return beard && Math.hypot((px - chinX) / 0.6, py - chinY) < u ? [...HAIR, 255] : [0, 0, 0, 0];
    });
    const [cx, cy] = gauge.chin, chinAfter = (fit, y) => fit.scale * y + fit.dy;
    const small = fitHead(head(0.75, cx - 4, cy - 30), placement, gauge);
    assert.ok(small.scale > 1.2 && small.scale <= 1.4, `scale ${small.scale}`); assert.ok(Math.abs(chinAfter(small, cy - 30) - cy) < 4, 'the chin is on the neck');
    const right = fitHead(head(1, cx, cy - 12), placement, gauge);
    assert.equal(right.scale, 1); assert.equal(right.dx, 0); assert.ok(Math.abs(right.dy - 12) < 4, `only lowered: ${right.dy}`);
    const big = fitHead(head(1.25, cx, cy), placement, gauge);
    assert.ok(!big || big.scale === 1, 'a big head is never made smaller');
    assert.equal(fitHead(head(1, cx, cy, { beard: true }), placement, gauge), null, 'a beard hides the chin: a right-sized head stays as drawn');
    assert.equal(fitHead(head(1, cx, cy - 12, { skin: [90, 140, 220] }), placement, gauge), null, 'nor is there a chin to find on a blue face');
    // Pale porcelain/pinkish anime skin is detected as a face (rather than falling back to hair-circle guesswork),
    // and poseAligned avoids blindly enlarging/lifting a head whose skin is non-human against a bulky template crown.
    const paleRight = fitHead(head(1, cx, cy - 12, { skin: [243, 231, 233] }), placement, gauge);
    assert.ok(paleRight && paleRight.scale === 1 && Math.abs(paleRight.dy - 12) < 4, `pale anime skin chin detected: ${JSON.stringify(paleRight)}`);
    const slightlySmallerBlue = fitHead(head(0.88, cx, cy, { skin: [90, 140, 220] }), placement, gauge, { poseAligned: true });
    assert.equal(slightlySmallerBlue, null, 'poseAligned skips crown-vs-hair circle blowup when no face is found');
    const smallBeard = fitHead(head(0.75, cx, cy - 30, { beard: true }), placement, gauge);
    assert.ok(smallBeard.scale > 1.2 && Math.abs(chinAfter(smallBeard, cy - 30) - cy) < 0.4 * gauge.skull, 'a small bearded head is enlarged to about the right place');
    const far = fitHead(head(1, cx - 40, cy), placement, gauge);
    assert.equal(far.scale, 1); assert.ok(far.dx > 20 && far.dx < 40, `a head far to the side comes back: ${far.dx}`);
    assert.equal(fitHead(makeImage(placement.width, placement.height), placement, gauge), null, 'an empty picture');
    // Blond hair has the colour of skin: down to the shoulders, its end is no chin, and the head stays where it was drawn.
    const blond = (size, x0, y0, long) => { const face = head(size, x0, y0), u = size * gauge.skull; for (let y = 0; y < placement.height; y += 1) for (let x = 0; x < placement.width; x += 1) { const px = x + placement.offsetX, py = y + placement.offsetY, at = (y * placement.width + x) * 4, inHair = Math.abs(px - (x0 - 0.35 * u)) < 1.35 * u && py > y0 - 1.6 * u && py < y0 + long; if ((inHair && !face.rgba[at + 3]) || (face.rgba[at + 3] && face.rgba[at] === HAIR[0])) face.rgba.set([235, 200, 140, 255], at); } return face; };
    for (const long of [12, 25, 40]) { const fit = fitHead(blond(1, cx, cy, long), placement, gauge); assert.ok(!fit || (fit.scale === 1 && fit.dy > -0.25 * gauge.skull), `blond hair ${long} px below the chin: ${JSON.stringify(fit)}`); }
    const smallBlond = fitHead(blond(0.7, cx, cy - 25, 30), placement, gauge);
    assert.ok(!smallBlond || chinAfter(smallBlond, cy - 25) > cy - 25 - 4, `enlarged, but not away from the neck: ${JSON.stringify(smallBlond)}`);
    // The same head drawn three times finer is measured alike.
    const fine = fitHead(resizeRgba(head(0.75, cx - 4, cy - 30), placement.width * 3, placement.height * 3), placement, gauge);
    assert.ok(Math.abs(fine.scale - small.scale) < 0.02 && Math.abs(fine.dy - small.dy) < 2);
    // The sliders: the size about the chin, the height in shares of the template's head.
    const larger = adjustHead(small, gauge.chin, original.height, 120, 0), higher = adjustHead(null, gauge.chin, original.height, 100, 10);
    assert.ok(Math.abs(larger.scale - 1.2 * small.scale) < 1e-9 && Math.abs(chinAfter(larger, cy - 30) - chinAfter(small, cy - 30)) < 1, 'the chin stays');
    assert.ok(higher.scale === 1 && higher.dx === 0 && Math.abs(higher.dy + 0.1 * original.height) < 1e-9); assert.equal(adjustHead(small, gauge.chin, original.height, 100, 0), small); assert.equal(adjustHead(null, gauge.chin, original.height, 100, 0), null);
    // Placed freely and placed in its box: the same picture.
    const picture = head(0.75, cx - 4, cy - 30), free = placeHead(picture, placement, small), boxed = placeHeadInBox(picture, placement, small);
    const again = readRect(layInto(free.image, { width: 600, height: 600, offsetX: -200 - free.placement.offsetX, offsetY: -200 - free.placement.offsetY }), 200 + placement.offsetX, 200 + placement.offsetY, placement.width, placement.height);
    let differ = 0; for (let at = 3; at < boxed.rgba.length; at += 4) if (Math.abs(again.rgba[at] - boxed.rgba[at]) > 60) differ += 1;
    assert.ok(differ < 0.01 * placement.width * placement.height, `${differ}`);
  },

  headRotatesClockwiseAboutChinIn1xAnd2x() {
    const { doc, images } = posedTemplate('205张让'), original = images.get('tou'), gauge = headGauge('205张让', doc, 'tou', original), placement = headPlacement(original);
    const [cx, cy] = gauge.chin;
    // Vertical plume extending 60px straight up from the chin (x = cx, y in [cy - 60, cy]).
    const plume = makeImage(placement.width, placement.height, (x, y) => {
      const px = x + placement.offsetX + 0.5, py = y + placement.offsetY + 0.5;
      if (Math.hypot(px - cx, py - cy) <= 4) return [240, 40, 40, 255]; // red chin dot
      if (Math.abs(px - cx) <= 3 && py >= cy - 60 && py < cy - 10) return [40, 120, 240, 255]; // blue top plume
      return [0, 0, 0, 0];
    });
    assert.equal(adjustHead(null, gauge.chin, original.height, 100, 0, 0), null, 'zero turn keeps null fit');
    const fit30 = adjustHead(null, gauge.chin, original.height, 100, 5, 30);
    assert.ok(fit30 && fit30.turn === 30 && Math.abs(fit30.pivot[0] - cx) < 1e-9 && Math.abs(fit30.pivot[1] - (cy - 0.05 * original.height)) < 1e-9);
    const placed1x = placeHead(plume, placement, fit30, 1);
    const placed2x = placeHead(plume, placement, fit30, 2);
    assert.deepEqual(placed2x.placement, placed1x.placement, '1x and 2x share identical 1x placement');
    assert.equal(placed2x.image.width, placed1x.placement.width * 2);
    assert.equal(placed2x.image.height, placed1x.placement.height * 2);
    const centroid = (img, sc, pick) => {
      let sx = 0, sy = 0, n = 0;
      for (let y = 0; y < img.height; y += 1) for (let x = 0; x < img.width; x += 1) {
        const idx = (y * img.width + x) * 4;
        if (img.rgba[idx + 3] > 128 && pick(img.rgba[idx], img.rgba[idx + 2])) {
          sx += placed1x.placement.offsetX + (x + 0.5) / sc;
          sy += placed1x.placement.offsetY + (y + 0.5) / sc;
          n += 1;
        }
      }
      assert.ok(n > 0, 'pixels found');
      return [sx / n, sy / n];
    };
    const chin1x = centroid(placed1x.image, 1, (r, b) => r > 180 && b < 100);
    const tip1x = centroid(placed1x.image, 1, (r, b) => b > 180 && r < 100);
    const chin2x = centroid(placed2x.image, 2, (r, b) => r > 180 && b < 100);
    const tip2x = centroid(placed2x.image, 2, (r, b) => b > 180 && r < 100);
    // Chin stays anchored at pivot = [cx, cy - 0.05 * height]; top plume tilts right (+x) by ~30° clockwise!
    assert.ok(Math.hypot(chin1x[0] - fit30.pivot[0], chin1x[1] - fit30.pivot[1]) < 1.5, `chin1x ${chin1x} vs ${fit30.pivot}`);
    assert.ok(Math.hypot(chin2x[0] - fit30.pivot[0], chin2x[1] - fit30.pivot[1]) < 1.0, `chin2x ${chin2x} vs ${fit30.pivot}`);
    const angleDeg = Math.atan2(tip1x[0] - chin1x[0], -(tip1x[1] - chin1x[1])) * 180 / Math.PI;
    assert.ok(Math.abs(angleDeg - 30) < 2.0, `clockwise 30° expected, got ${angleDeg.toFixed(2)}°`);
    assert.ok(Math.hypot(tip2x[0] - tip1x[0], tip2x[1] - tip1x[1]) < 0.8, '2x matches 1x geometry');
    // placeHeadInBox matches placeHead inside the roomy head box.
    const boxed30 = placeHeadInBox(plume, placement, fit30);
    const cropped = readRect(
      layInto(placed1x.image, { width: 600, height: 600, offsetX: -200 - placed1x.placement.offsetX, offsetY: -200 - placed1x.placement.offsetY }),
      200 + placement.offsetX,
      200 + placement.offsetY,
      placement.width,
      placement.height,
    );
    let diff = 0;
    for (let at = 3; at < boxed30.rgba.length; at += 4) if (Math.abs(cropped.rgba[at] - boxed30.rgba[at]) > 40) diff += 1;
    assert.ok(diff < 0.005 * placement.width * placement.height, `placeHeadInBox diff ${diff}`);
    // Mirrored head attachments (e.g. 6020貂蝉 tou_b) invert image-space turn so screen clockwise stays clockwise.
    assert.equal(isHeadMirrored(doc, 'tou', original), false);
    assert.equal(headTurnInImage(doc, 'tou', original, 15), 15);
    const dc = posedTemplate('6020貂蝉');
    assert.equal(isHeadMirrored(dc.doc, 'daiji', dc.images.get('daiji')), false);
    assert.equal(isHeadMirrored(dc.doc, 'tou_b', dc.images.get('tou_b')), true);
    assert.equal(headTurnInImage(dc.doc, 'tou_b', dc.images.get('tou_b'), 15), -15);
    // Mesh head (217双刀兵) builds valid ShapedOutput with rotated head without clipping.
    const meshTpl = posedTemplate('217双刀兵'), meshOrig = meshTpl.images.get('head'), meshGauge = headGauge('217双刀兵', meshTpl.doc, 'head', meshOrig), meshBox = headPlacement(meshOrig);
    const meshTurned = placeHead(layInto(meshOrig, meshBox), meshBox, adjustHead(null, meshGauge.chin, meshOrig.height, 110, 0, -20));
    const docCopy = structuredClone(meshTpl.doc);
    const canvas = widenInPlace(docCopy, 'head', meshOrig, meshTurned);
    assert.ok(canvas.width >= meshTurned.placement.width && canvas.height >= meshTurned.placement.height);
  },

  headShiftsHorizontallyIn1xAnd2xWithRotationAndMirror() {
    const { doc, images } = posedTemplate('205张让'), original = images.get('tou'), gauge = headGauge('205张让', doc, 'tou', original), placement = headPlacement(original);
    const [cx, cy] = gauge.chin;
    const plume = makeImage(placement.width, placement.height, (x, y) => {
      const px = x + placement.offsetX + 0.5, py = y + placement.offsetY + 0.5;
      if (Math.hypot(px - cx, py - cy) <= 4) return [240, 40, 40, 255];
      if (Math.abs(px - cx) <= 3 && py >= cy - 60 && py < cy - 10) return [40, 120, 240, 255];
      return [0, 0, 0, 0];
    });
    const centroid = (placed, sc, pick) => {
      let sx = 0, sy = 0, n = 0;
      for (let y = 0; y < placed.image.height; y += 1) for (let x = 0; x < placed.image.width; x += 1) {
        const idx = (y * placed.image.width + x) * 4;
        if (placed.image.rgba[idx + 3] > 128 && pick(placed.image.rgba[idx], placed.image.rgba[idx + 2])) {
          sx += placed.placement.offsetX + (x + 0.5) / sc;
          sy += placed.placement.offsetY + (y + 0.5) / sc;
          n += 1;
        }
      }
      assert.ok(n > 0, 'pixels found');
      return [sx / n, sy / n];
    };
    assert.equal(adjustHead(null, gauge.chin, original, 100, 0, 0, 0), null, 'zero adjustments keep null fit');

    const fitShift = adjustHead(null, gauge.chin, original, 100, 0, 0, 10);
    assert.ok(fitShift && fitShift.scale === 1 && Math.abs(fitShift.dx - 0.1 * original.width) < 1e-9 && fitShift.dy === 0);
    const shift1x = placeHead(plume, placement, fitShift, 1);
    const shift2x = placeHead(plume, placement, fitShift, 2);
    assert.deepEqual(shift2x.placement, shift1x.placement, '1x and 2x share placement on horizontal shift');
    const shiftChin1x = centroid(shift1x, 1, (r, b) => r > 180 && b < 100);
    const shiftChin2x = centroid(shift2x, 2, (r, b) => r > 180 && b < 100);
    assert.ok(Math.hypot(shiftChin1x[0] - (cx + 0.1 * original.width), shiftChin1x[1] - cy) < 1.2, `shiftChin1x ${shiftChin1x}`);
    assert.ok(Math.hypot(shiftChin2x[0] - (cx + 0.1 * original.width), shiftChin2x[1] - cy) < 1.0, `shiftChin2x ${shiftChin2x}`);

    const fitCombo = adjustHead(null, gauge.chin, original, 115, 5, 30, -12);
    const expectedPivot = [cx - 0.12 * original.width, cy - 0.05 * original.height];
    assert.ok(fitCombo && fitCombo.turn === 30 && Math.abs(fitCombo.pivot[0] - expectedPivot[0]) < 1e-9 && Math.abs(fitCombo.pivot[1] - expectedPivot[1]) < 1e-9);
    const combo1x = placeHead(plume, placement, fitCombo, 1);
    const combo2x = placeHead(plume, placement, fitCombo, 2);
    assert.deepEqual(combo2x.placement, combo1x.placement, '1x and 2x share placement on combined fit');
    const chin1x = centroid(combo1x, 1, (r, b) => r > 180 && b < 100);
    const tip1x = centroid(combo1x, 1, (r, b) => b > 180 && r < 100);
    const chin2x = centroid(combo2x, 2, (r, b) => r > 180 && b < 100);
    const tip2x = centroid(combo2x, 2, (r, b) => b > 180 && r < 100);
    assert.ok(Math.hypot(chin1x[0] - expectedPivot[0], chin1x[1] - expectedPivot[1]) < 1.5, `combo chin1x ${chin1x} vs ${expectedPivot}`);
    assert.ok(Math.hypot(chin2x[0] - expectedPivot[0], chin2x[1] - expectedPivot[1]) < 1.0, `combo chin2x ${chin2x} vs ${expectedPivot}`);
    const angleDeg = Math.atan2(tip1x[0] - chin1x[0], -(tip1x[1] - chin1x[1])) * 180 / Math.PI;
    assert.ok(Math.abs(angleDeg - 30) < 2.0, `clockwise 30° expected, got ${angleDeg.toFixed(2)}°`);
    assert.ok(Math.hypot(tip2x[0] - tip1x[0], tip2x[1] - tip1x[1]) < 0.8, '2x matches 1x geometry');
    const boxedCombo = placeHeadInBox(plume, placement, fitCombo);
    const cropped = readRect(
      layInto(combo1x.image, { width: 600, height: 600, offsetX: -200 - combo1x.placement.offsetX, offsetY: -200 - combo1x.placement.offsetY }),
      200 + placement.offsetX,
      200 + placement.offsetY,
      placement.width,
      placement.height,
    );
    let diff = 0;
    for (let at = 3; at < boxedCombo.rgba.length; at += 4) if (Math.abs(cropped.rgba[at] - boxedCombo.rgba[at]) > 40) diff += 1;
    assert.ok(diff < 0.005 * placement.width * placement.height, `placeHeadInBox combo diff ${diff}`);

    // Mirroring keeps screen-right consistent across mirrored attachments (6020貂蝉 tou_b).
    assert.equal(headShiftInImage(doc, 'tou', original, 15), 15);
    const dc = posedTemplate('6020貂蝉');
    assert.equal(headShiftInImage(dc.doc, 'daiji', dc.images.get('daiji'), 15), 15);
    assert.equal(headShiftInImage(dc.doc, 'tou_b', dc.images.get('tou_b'), 15), -15);
    assert.equal(headShiftInImage(dc.doc, 'tou_b', dc.images.get('tou_b'), 0), 0);

    // Mesh head (217双刀兵) handles extreme combined shift + rise + scale + turn without clipping.
    const meshTpl = posedTemplate('217双刀兵'), meshOrig = meshTpl.images.get('head'), meshGauge = headGauge('217双刀兵', meshTpl.doc, 'head', meshOrig), meshBox = headPlacement(meshOrig);
    for (const [sz, r, t, sh] of [[160, 30, 45, 30], [160, -30, -45, -30]]) {
      const placedMesh = placeHead(layInto(meshOrig, meshBox), meshBox, adjustHead(null, meshGauge.chin, meshOrig, sz, r, t, sh));
      const canvasCopy = widenInPlace(structuredClone(meshTpl.doc), 'head', meshOrig, placedMesh);
      assert.ok(canvasCopy.width >= placedMesh.placement.width && canvasCopy.height >= placedMesh.placement.height);
    }
  },

  warmWhiteBeardsAreNoFaces() {
    // The templates' own white-haired heads with a warm tint, right-sized and in place: they stay there.
    for (const id of ['6018董卓', '501魔神诸葛亮', '216火攻兵1', '主角2', '6019甄姬']) {
      const { doc, frame, images } = posedTemplate(id), { regionName } = poseMaps(doc, frame, images).find((entry) => isHead(id, entry.regionName)), original = images.get(regionName), gauge = headGauge(id, doc, regionName, original), placement = headPlacement(original);
      for (const tint of [[1, 0.965, 0.9], [1, 0.9, 0.72]]) {
        const whole = layInto(original, placement);
        for (let at = 0; at < whole.rgba.length; at += 4) for (let k = 0; k < 3; k += 1) whole.rgba[at + k] = Math.round(Math.max(...whole.rgba.subarray(at, at + 3)) * tint[k]);
        const fit = fitHead(whole, placement, gauge);
        assert.ok(!fit || fit.dy + (fit.scale - 1) * gauge.chin[1] > -0.25 * gauge.skull, `${id} ${tint}: raised by ${fit && (-(fit.dy + (fit.scale - 1) * gauge.chin[1]) / gauge.skull).toFixed(2)} skulls`);
      }
    }
  },

  enlargedHeadStaysWholeOnTheSheet() {
    // A small head with a tall topknot: enlarged to the full, its top would leave the box and be cut off flat.
    const { doc, images } = posedTemplate('205张让'), original = images.get('tou'), gauge = headGauge('205张让', doc, 'tou', original), placement = headPlacement(original), [cx, cy] = gauge.chin, u = 0.75 * gauge.skull;
    const tall = makeImage(placement.width * 3, placement.height * 3, (x, y) => { const px = x / 3 + placement.offsetX, py = y / 3 + placement.offsetY; return Math.hypot(px - (cx - 0.35 * u), py - (cy - 1.55 * u)) < 1.4 * u || (Math.abs(px - (cx - 0.5 * u)) < 0.5 * u && py < cy - 2 * u && py > placement.offsetY + 8) ? [...HAIR, 255] : [0, 0, 0, 0]; });
    const fit = fitHead(tall, placement, gauge), inside = fitInBox(tall, placement, gauge, fit), moved = placeHeadInBox(tall, placement, inside);
    assert.ok(fit.scale > 1.2, `${fit.scale}`); assert.ok(inside.scale < fit.scale && inside.scale >= 1, `${inside.scale}`);
    const row = (image, y) => { let n = 0; for (let x = 0; x < image.width; x += 1) if (image.rgba[(y * image.width + x) * 4 + 3] > 128) n += 1; return n; };
    assert.equal(row(moved, 0), 0, 'nothing is cut off at the top'); assert.ok(row(placeHeadInBox(tall, placement, fit), 0) > 0, 'it would have been');
    // A head with room to grow is enlarged to the full.
    const bald = makeImage(placement.width, placement.height, (x, y) => (Math.hypot(x + placement.offsetX - (cx - 0.35 * u), y + placement.offsetY - (cy - 1.55 * u)) < 1.4 * u ? [...HAIR, 255] : [0, 0, 0, 0])), full = fitHead(bald, placement, gauge);
    assert.deepEqual(fitInBox(bald, placement, gauge, full), full);
  },

  shortHairMatchesAManedTemplate() {
    // The new character has none of the template's mane: the bodies match all the same, and a wider robe is found.
    for (const id of ['506魔神张角', '主角2', '6019甄姬']) {
      const posed = posedTemplate(id), { doc, frame, images } = posed, [mark] = headMarks(id, doc, frame, images), onHead = new Set([...slotsOnHead(doc, shownRegions(doc, frame), (name) => isHead(id, name))].map((slot) => slot + 1));
      const { image } = widerPose(posed, 24, 0.45, 0.8), middle = [mark.chin[0] - 0.4 * mark.skull, mark.chin[1] - 1.5 * mark.skull], pose = { width: 1024, height: 1024, rgba: image.rgba.slice() };
      for (let at = 0; at < 1024 * 1024; at += 1) { const x = at % 1024, y = (at - x) / 1024, bald = Math.hypot(x - middle[0], y - middle[1]) < 1.5 * mark.skull; if (bald) pose.rgba.set([...HAIR, 255], at * 4); else if (onHead.has(frame.slotAt[at])) pose.rgba.set([...BACKGROUND, 255], at * 4); }
      const found = growthFor(posed, pose);
      if (process.env.SHOW) console.log(`     ${id}: ${found.reason}, matched ${found.alignment.matched.toFixed(2)}, scale ${found.alignment.scale.toFixed(3)}`);
      assert.equal(found.reason, 'ok', `${id}: matched ${found.alignment.matched.toFixed(2)}`); assert.ok(Math.abs(found.alignment.scale - 1) < 0.04, `${id}: scale ${found.alignment.scale}`);
    }
  },

  headLookingTheWrongWayIsPutRight() {
    // The latest real run: every picture sent showed the character looking left, so the pose image did too, with a smaller head.
    const PINK = [255, 0, 170], bare = ['205张让', '6013孙尚香', '6014蔡文姬', '主角2'];
    for (const id of bare) {
      const posed = posedTemplate(id), { doc, frame, images } = posed, [mark] = headMarks(id, doc, frame, images), plain = makeImage(1024, 1024, (x, y) => { const at = (y * 1024 + x) * 4, a = frame.guide.rgba[at + 3] / 255; return [...PINK.map((value, k) => Math.round(frame.guide.rgba[at + k] * a + value * (1 - a))), 255]; });
      const drawn = { width: 1024, height: 1024, bits: Uint8Array.from({ length: 1024 * 1024 }, (_, at) => (frame.guide.rgba[at * 4 + 3] >= 128 ? 1 : 0)) }, look = (pose, turn) => straightenHead({ templateId: id, template: posed.template, doc, frame, pose, originals: images }, turn);
      const asIs = look(plain); assert.ok(asIs && !asIs.turned && !asIs.image, `${id}: a head that is right stays as drawn: ${JSON.stringify(asIs && { turned: asIs.turned, changed: Boolean(asIs.image) })}`);
      const [cx, cy] = mark.chin, s = mark.skull, cut = cutHeadOff(plain, drawn, { left: cx - 3.5 * s, right: cx + 3 * s, top: cy - 5 * s, bottom: cy + 0.8 * s, skull: s });
      assert.equal(cut.faces, 'right', id);
      // Turned, a quarter smaller and half a skull too high.
      const wrong = withoutHead(plain, drawn, cut, PINK); layHead(wrong, mirrorHead(cut), { scale: 0.75, dx: 0.25 * cut.chin[0], dy: 0.25 * cut.chin[1] - 0.5 * s });
      const fixed = look(wrong);
      // Under 主角2's mane a head can be a quarter smaller without showing it: it is turned, and the slider does the rest.
      if (id === '主角2') { assert.ok(fixed?.turned && fixed.image, id); continue; }
      assert.ok(fixed?.turned && fixed.enlarged && fixed.image, `${id}: ${JSON.stringify(fixed && { turned: fixed.turned, enlarged: fixed.enlarged })}`);
      let both = 0, either = 0, wrongBoth = 0, wrongEither = 0; const isHeadAt = (image, at) => Math.max(...PINK.map((value, k) => Math.abs(image.rgba[at * 4 + k] - value))) > 60;
      for (let y = Math.floor(cy - 4 * s); y < cy - 0.2 * s; y += 1) for (let x = Math.floor(cx - 3 * s); x < cx + 2.5 * s; x += 1) { if (x < 0 || y < 0 || x > 1023) continue; const at = y * 1024 + x, a = isHeadAt(plain, at), b = isHeadAt(fixed.image, at), c = isHeadAt(wrong, at); if (a && b) both += 1; if (a || b) either += 1; if (a && c) wrongBoth += 1; if (a || c) wrongEither += 1; }
      if (process.env.SHOW) console.log(`     ${id}: head overlap ${(wrongBoth / wrongEither).toFixed(2)} → ${(both / either).toFixed(2)}`);
      assert.ok(both / either > 0.8 && both / either > wrongBoth / wrongEither + 0.15, `${id}: ${(wrongBoth / wrongEither).toFixed(2)} → ${(both / either).toFixed(2)}`);
      assert.ok(!look(fixed.image)?.image, `${id}: nothing more to do`);
      // The whole character drawn larger than the template, so that a head to match would run out of the picture at the top.
      if (id === '205张让') {
        const large = makeImage(1024, 1024, () => [...PINK, 255]), grown = resizeRgba(wrong, 1106, 1106), feet = frame.guide.height;
        for (let y = 0; y < 1024; y += 1) for (let x = 0; x < 1024; x += 1) { const u = x, v = y + 1106 - feet; if (v >= 0 && v < 1106 && u < 1106) large.rgba.set(grown.rgba.subarray((v * 1106 + u) * 4, (v * 1106 + u) * 4 + 4), (y * 1024 + x) * 4); }
        const whole = look(large); assert.ok(whole?.image && whole.turned, 'found on the larger character');
        const count = (test) => { let n = 0; for (let at = 0; at < 1024 * 1024; at += 1) if (test(at) && isHeadAt(whole.image, at)) n += 1; return n; };
        assert.equal(count((at) => at < 1024 * 4 || at % 1024 < 4 || at % 1024 > 1019 || at >= 1024 * 1020), 0, 'nothing is cut off at the edge');
        let same = 0, all2 = 0; for (let at = 0; at < 1024 * 1024; at += 1) { const a = isHeadAt(plain, at), b = isHeadAt(whole.image, at); if (a && b) same += 1; if (a || b) all2 += 1; }
        if (process.env.SHOW) console.log(`     larger character: overlap with the template ${(same / all2).toFixed(2)}`);
        assert.ok(same / all2 > 0.85, `it stands where the template does: ${(same / all2).toFixed(2)}`);
      }
      // 头左右翻转 turns it the other way all the same.
      const back = look(plain, true); assert.ok(back.turned && back.image, id);
      assert.ok(findGrowth({ templateId: id, template: posed.template, doc, frame, pose: fixed.image, originals: images }).heads.size === 1, id);
    }
    // No face of a human colour, or none near the place: left alone.
    const posed = posedTemplate('205张让'), { image } = newHeadPose(posed);
    assert.equal(straightenHead({ templateId: '205张让', template: posed.template, doc: posed.doc, frame: posed.frame, pose: image, originals: posed.images }), null);
    assert.equal(straightenHead({ templateId: '205张让', template: posed.template, doc: posed.doc, frame: posed.frame, pose: poseImage(() => false, () => [0, 0, 0]), originals: posed.images }), null);
  },

  sheetShowsTheHeadAtTheTemplatesSize() {
    // The pose image's head is a quarter too small and floats: the parts sheet shows it right-sized and on the neck, so that the model redraws it like that.
    const posed = posedTemplate('205张让'), { doc, frame, images } = posed, original = images.get('tou'), gauge = headGauge('205张让', doc, 'tou', original), placement = headPlacement(original), [mark] = headMarks('205张让', doc, frame, images);
    const onHead = new Set([...slotsOnHead(doc, shownRegions(doc, frame), (name) => isHead('205张让', name))].map((slot) => slot + 1)), base = recoloured(frame), solid = solidAt(frame), u = 0.75 * mark.skull, [cx, cy] = [mark.chin[0] - 4, mark.chin[1] - 0.55 * mark.skull];
    const inBody = (x, y) => solid(x, y) && !onHead.has(frame.slotAt[Math.floor(y) * 1024 + Math.floor(x)]), hair = (x, y) => Math.hypot(x - (cx - 0.35 * u), y - (cy - 1.55 * u)) < 1.4 * u, f = (x, y) => Math.hypot((x - (cx - 0.1 * u)) / 0.95, y - (cy - 0.95 * u));
    const pose = poseImage((x, y) => inBody(x, y) || hair(x, y) || f(x, y) < 0.95 * u, (x, y) => (f(x, y) < 0.95 * u - 3 ? FACE : f(x, y) < 0.95 * u ? [15, 12, 12] : hair(x, y) ? HAIR : base(x, y)));
    const found = growthFor(posed, pose), picture = found.heads.get('tou');
    assert.ok(picture, found.reason); assert.deepEqual([picture.width, picture.height], [placement.width * 3, placement.height * 3]);
    const circle = largestCircle(resizeRgba(picture, placement.width, placement.height));
    assert.ok(circle.radius > 1.2 * gauge.skull, `${(circle.radius / gauge.skull).toFixed(2)} skulls`); assert.equal(fitHead(picture, placement, gauge)?.scale ?? 1, 1);
  },

  eyesNearTheBackgroundColourStay() {
    // The first real run: teal eyes on a cyan background came out as holes.
    const posed = posedTemplate('205张让'), { frame } = posed, base = newHeadPose(posed), head = [...base.headSlots][0];
    let minX = 1024, maxX = 0, minY = 1024, maxY = 0;
    for (let at = 0; at < frame.slotAt.length; at += 1) if (frame.slotAt[at] === head) { const x = at % 1024, y = (at - x) / 1024; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    const cx = Math.round((minX + maxX) / 2), cy = Math.round(minY + (maxY - minY) * 0.62), EYE = [70, 175, 95], near = (x, y, ex, r) => Math.hypot(x - ex, y - cy) < r;
    const pose = { width: 1024, height: 1024, rgba: base.image.rgba.slice() };
    // Two eyes in a shade of the background's own hue, and one gap through which the plain background is seen.
    for (let y = cy - 20; y <= cy + 20; y += 1) for (let x = cx - 60; x <= cx + 60; x += 1) { if (near(x, y, cx - 40, 9) || near(x, y, cx + 10, 9)) pose.rgba.set([...EYE, 255], (y * 1024 + x) * 4); if (near(x, y, cx + 45, 10)) pose.rgba.set([...BACKGROUND, 255], (y * 1024 + x) * 4); }
    const found = growthFor(posed, pose), picture = found.heads.get('tou'), placement = headPlacement(posed.images.get('tou')), map = poseMaps(posed.doc, frame, posed.images).find((entry) => entry.regionName === 'tou');
    const at = (x, y) => { let best = null, d = Infinity; for (let v = 0; v < picture.height; v += 2) for (let u = 0; u < picture.width; u += 2) { const [gx, gy] = map.toGuide((u + 0.5) / 3 + placement.offsetX, (v + 0.5) / 3 + placement.offsetY), e = Math.hypot(gx - x, gy - y); if (e < d) { d = e; best = [...picture.rgba.subarray((v * picture.width + u) * 4, (v * picture.width + u) * 4 + 4)]; } } return best; };
    for (const ex of [cx - 40, cx + 10]) { const pixel = at(ex, cy); assert.ok(pixel[3] === 255 && Math.max(...EYE.map((value, k) => Math.abs(value - pixel[k]))) < 12, `eye ${pixel}`); }
    assert.equal(at(cx + 45, cy)[3], 0, 'a gap stays a gap');
  },

  headKeepsColoursNearTheSheetsBackground() {
    const posed = posedTemplate('205张让'), loaded = loadDistTemplate('205张让');
    const prepared = prepareReskin({ template: posed.template, pagePma: loaded.loadPagePma(), originals: loaded.loadOriginals(), heads: true });
    const index = prepared.sheets.findIndex((sheet) => sheet.slots.some((slot) => slot.regionName === 'tou')), plan = prepared.sheets[index], slot = plan.slots.find((entry) => entry.regionName === 'tou');
    const background = parseHexColor(plan.backgroundColor), jewel = background.map((value) => (value > 128 ? value - 45 : value + 45)), cut = (image) => cutRequest(plan, image, prepared.originals, prepared.heads, prepared.pictures).parts.find((part) => part.regionName === 'tou');
    const paint = (change) => { const sheet = { ...prepared.sheetImages[index], rgba: prepared.sheetImages[index].rgba.slice() }; for (let y = 0; y < slot.height; y += 1) for (let x = 0; x < slot.width; x += 1) { const colour = change(x / slot.width, y / slot.height); if (colour) sheet.rgba.set([...colour, 255], ((slot.y + y) * sheet.width + slot.x + x) * 4); } return sheet; };
    const good = cut(prepared.sheetImages[index]); assert.ok(!good.suspect && good.overlap > 0.95, `${good.overlap}`);
    const withJewel = cut(paint((u, v) => (Math.hypot(u - 0.52, (v - 0.62) * slot.height / slot.width) < 0.03 ? jewel : null)));
    const alphaAt = (image, u, v) => image.rgba[(Math.floor(v * image.height) * image.width + Math.floor(u * image.width)) * 4 + 3];
    assert.equal(alphaAt(withJewel.image, 0.52, 0.62), 255, 'a jewel of nearly the background colour is no hole');
    // The latest real run: the sheet's blue between two loops of a ribbon came back as part of the head.
    const withGap = cut(paint((u, v) => { const d = Math.hypot(u - 0.52, (v - 0.62) * slot.height / slot.width); return d < 0.03 ? background.map((value) => (value > 128 ? value - 6 : value + 6)) : null; }));
    assert.ok(alphaAt(withGap.image, 0.52, 0.62) < 20, 'the plain background seen through the head is a gap');
    const neighbour = cut(paint((u, v) => (u > 0.93 && v > 0.2 && v < 0.6 ? [150, 150, 160] : null)));
    assert.equal(alphaAt(neighbour.image, 0.97, 0.4), 0, 'a neighbour reaching into the room is dropped'); assert.ok(!neighbour.suspect);
    const tooLarge = cut(paint((u, v) => (Math.hypot(u - 0.5, v - 0.55) < 0.56 ? SKIN : null)));
    assert.ok(tooLarge.suspect, 'a head running out of its room is flagged');
    assert.ok(cut(paint(() => background)).suspect, 'a blank one too');
  },

  chinReachingPastTheOldHeadIsWhole() {
    // A round face with a drawn outline, lower and wider than the template's beard, over its armour.
    for (const id of ['217双刀兵', '216火攻兵1', '500魔神张飞', '6018董卓']) {
      const posed = posedTemplate(id), { frame } = posed, map = poseMaps(posed.doc, frame, posed.images).find((entry) => isHead(id, entry.regionName)), original = posed.images.get(map.regionName);
      const [cx, cy] = map.toGuide(original.width / 2, original.height * 0.62), [ex] = map.toGuide(original.width / 2 + Math.min(original.width, original.height) * 0.55, original.height * 0.62), r = Math.abs(ex - cx), base = recoloured(frame), solid = solidAt(frame);
      const pose = poseImage((x, y) => solid(x, y) || Math.hypot(x - cx, y - cy) < r, (x, y) => { const d = Math.hypot(x - cx, y - cy); return d < r - 4 ? SKIN : d < r ? [15, 12, 12] : base(x, y); });
      const picture = growthFor(posed, pose).heads.get(map.regionName), placement = headPlacement(original);
      assert.ok(picture, `${id}: the head is found`);
      let inside = 0, kept = 0;
      for (let v = 0; v < picture.height; v += 3) for (let u = 0; u < picture.width; u += 3) { const [gx, gy] = map.toGuide((u + 0.5) / 3 + placement.offsetX, (v + 0.5) / 3 + placement.offsetY); if (Math.hypot(gx - cx, gy - cy) > r - 6) continue; inside += 1; if (picture.rgba[(v * picture.width + u) * 4 + 3] > 200) kept += 1; }
      assert.ok(kept / inside > 0.95, `${id}: ${(100 * kept / inside).toFixed(1)} % of the new face is there`);
    }
  },
  growthShareIsClamped() {
    assert.deepEqual([0, 0.004, 0.354, 0.35, 1, 3, Number.NaN].map(clampGrowth), [0.01, 0.01, 0.35, 0.35, 1, 1, 0.35]);
  },

  growthLimitIsTheUsersShare() {
    // Room far beyond any limit: each share stops the parts at its own distance, and more share grows more.
    const posed = posedTemplate('205张让'), pose = widerPose(posed, 200, 0.45, 0.8).image;
    const grown = (found) => [...found.parts].reduce((sum, [name, { image }]) => sum + image.width * image.height - posed.images.get(name).width * posed.images.get(name).height, 0);
    const runs = [0.1, 0.35, 1].map((share) => ({ share, found: findGrowth({ template: posed.template, doc: posed.doc, frame: posed.frame, pose, originals: posed.images }, share) }));
    for (const { share, found } of runs) {
      assert.equal(found.reason, 'ok', `${share}`);
      for (const [name, { placement }] of found.parts) {
        const { width, height } = posed.images.get(name), limit = share * Math.sqrt(width * height) + 3;
        const out = Math.max(-placement.offsetX, -placement.offsetY, placement.offsetX + placement.width - width, placement.offsetY + placement.height - height);
        assert.ok(out <= limit, `${share} ${name}: ${out} px out, limit ${limit.toFixed(1)}`);
      }
    }
    const sizes = runs.map(({ found }) => grown(found));
    assert.ok(sizes[0] < sizes[1] && sizes[1] < sizes[2], sizes.join(' < '));
    // Not given, it is the share it always was.
    assert.equal(grown(growthFor(posed, pose)), sizes[1]);
  },

  posePictureOfAnotherShapeLinesUp() {
    // The user's own pose image, cut tighter than the template's square picture: given room, it matches again.
    const posed = posedTemplate('205张让'), { image } = widerPose(posed, 24, 0.45, 0.8), wanted = [...growthFor(posed, image).parts.keys()].sort();
    let top = 1024, bottom = 0, left = 1024, right = 0;
    for (let y = 0; y < 1024; y += 1) for (let x = 0; x < 1024; x += 1) if (channelDistance(image.rgba, (y * 1024 + x) * 4, BACKGROUND) > 30) { top = Math.min(top, y); bottom = Math.max(bottom, y); left = Math.min(left, x); right = Math.max(right, x); }
    const wide = readRect(image, 0, top - 24, 1024, bottom - top + 48), tall = readRect(image, left - 24, 0, right - left + 48, 1024);
    for (const [name, cut] of [['wide', wide], ['tall', tall]]) {
      assert.equal(growthFor(posed, cut).reason, 'pose-mismatch', `${name}: as it is`);
      const framed = framePose(cut, 1024, 1024);
      assert.equal(framed.width, framed.height, name);
      assert.ok(channelDistance(framed.rgba, 0, BACKGROUND) < 4, `${name}: the room is the picture's background`);
      const found = growthFor(posed, framed);
      assert.equal(found.reason, 'ok', name);
      assert.deepEqual([...found.parts.keys()].sort(), wanted, name);
    }
    assert.equal(framePose(image, 1024, 1024), image, 'a square one stays as it is');
  },

  evenGrowthWidensEveryClothPartAllRound() {
    for (const id of listDistTemplateIds()) {
      const posed = posedTemplate(id), loaded = loadDistTemplate(id), atlasText = new TextDecoder().decode(loaded.readBytes(loaded.runtime.atlasPath));
      for (const share of [EVEN_GROWTH, 1]) {
        const parts = growEvenly(posed.template, posed.images, share);
        assert.ok(parts.size > 0, `${id}: nothing widened`);
        for (const [name, { image, placement }] of parts) {
          assert.ok(canWiden(id, name), `${id}/${name}`);
          const original = posed.images.get(name), reach = share * Math.sqrt(original.width * original.height);
          assert.ok(placement.width === image.width && placement.height === image.height, `${id}/${name}`);
          // The solid outline moves out by the share on every side.
          const box = (picture, dx, dy) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let y = 0; y < picture.height; y += 1) for (let x = 0; x < picture.width; x += 1) if (picture.rgba[(y * picture.width + x) * 4 + 3] >= 128) { x0 = Math.min(x0, x + dx); y0 = Math.min(y0, y + dy); x1 = Math.max(x1, x + dx); y1 = Math.max(y1, y + dy); } return [x0, y0, x1, y1]; };
          const [a, b] = [box(original, 0, 0), box(image, placement.offsetX, placement.offsetY)], sides = [a[0] - b[0], a[1] - b[1], b[2] - a[2], b[3] - a[3]];
          assert.ok(sides.every((side) => side >= reach - 2.5 && side <= reach + 1), `${id}/${name} at ${share}: ${sides.map((side) => side.toFixed(1))} instead of ${reach.toFixed(1)}`);
          // Well inside, the part is the template's own picture.
          let inner = 0, same = 0;
          for (let y = 5; y < original.height - 5; y += 2) for (let x = 5; x < original.width - 5; x += 2) {
            let deep = true;
            for (let sy = -5; sy <= 5 && deep; sy += 1) for (let sx = -5; sx <= 5; sx += 1) if (original.rgba[((y + sy) * original.width + x + sx) * 4 + 3] < 128) { deep = false; break; }
            if (!deep || original.rgba[(y * original.width + x) * 4 + 3] < 255) continue;
            inner += 1;
            const from = (y * original.width + x) * 4, to = ((y - placement.offsetY) * image.width + x - placement.offsetX) * 4;
            if ([0, 1, 2, 3].every((k) => image.rgba[to + k] === original.rgba[from + k])) same += 1;
          }
          assert.ok(same === inner, `${id}/${name}: ${inner - same} of ${inner} inner pixels changed`);
        }
        // The download holds them, and the character is drawn wider.
        const output = buildShapedOutput({ skelBytes: posed.skel, atlasText, pagesPma: [loaded.loadPagePma()], idle: null, widened: [...parts].map(([regionName, widened]) => ({ regionName, original: posed.images.get(regionName), widened, image: widened.image })) });
        const images = new Map(posed.all);
        for (const name of parts.keys()) images.set(name, fromAtlas(output, name));
        const shown = renderIdle(output.skeleton, images, { hiddenSlots: posed.hiddenSlots, view: posed.frame.worldToImage }).guide;
        let before = 0, after = 0;
        for (let at = 0; at < 1024 * 1024; at += 1) { if (posed.frame.guide.rgba[at * 4 + 3] >= 128) before += 1; if (shown.rgba[at * 4 + 3] >= 128) after += 1; }
        if (process.env.SHOW) console.log(`     ${id} at ${share}: ${parts.size} parts, ${output.pagesPma.length} page(s), character ${(100 * after / before).toFixed(0)} %`);
        assert.ok(after > before * (share < 0.5 ? 1.03 : 1.15), `${id} at ${share}: ${before} → ${after} pixels`);
      }
    }
  },

  scarredFaceIsNotSlicedOrMisflipped() {
    // Draw a synthetic right-facing bare face with a diagonal red scar bisecting the face into two skin patches.
    const posed = posedTemplate('205张让'), { doc, frame, images } = posed, [mark] = headMarks('205张让', doc, frame, images);
    const PINK = [217, 33, 217];
    const scarred = makeImage(1024, 1024, (x, y) => {
      const at = (y * 1024 + x) * 4, a = frame.guide.rgba[at + 3] / 255;
      return [...PINK.map((value, k) => Math.round(frame.guide.rgba[at + k] * a + value * (1 - a))), 255];
    });
    const drawn = { width: 1024, height: 1024, bits: Uint8Array.from({ length: 1024 * 1024 }, (_, at) => (frame.guide.rgba[at * 4 + 3] >= 128 ? 1 : 0)) };
    const [cx, cy] = mark.chin, s = mark.skull, within = { left: cx - 3.5 * s, right: cx + 3.5 * s, top: cy - 5 * s, bottom: cy + 0.8 * s, skull: s };
    const before = cutHeadOff(scarred, drawn, within);
    assert.ok(before && before.faces === 'right', `baseline: ${before?.faces}`);
    // Paint a 5px diagonal scar across the face, splitting upper cheek from chin.
    for (let t = -s * 1.1; t <= s * 1.1; t += 0.5) {
      const sx = Math.round(cx - 0.1 * s + t * 0.9), sy = Math.round(cy - 0.7 * s - t * 0.65);
      for (let oy = -2; oy <= 2; oy += 1) for (let ox = -2; ox <= 2; ox += 1) {
        const px = sx + ox, py = sy + oy;
        if (px >= 0 && py >= 0 && px < 1024 && py < 1024 && drawn.bits[py * 1024 + px]) scarred.rgba.set([185, 30, 35, 255], (py * 1024 + px) * 4);
      }
    }
    const merged = cutHeadOff(scarred, drawn, within);
    assert.ok(merged, 'thin scar patches merge into one intact face');
    assert.equal(merged.faces, 'right', 'scar does not flip facing to left');
    assert.ok(Math.abs(merged.chin[1] - before.chin[1]) <= 4, `chin preserved: ${merged.chin[1]} vs ${before.chin[1]}`);
    // A thick horizontal blindfold/mask splitting the face beyond merge gap safely aborts instead of slicing across the face.
    const wideBand = { width: 1024, height: 1024, rgba: scarred.rgba.slice() };
    for (let y = Math.round(cy - 0.85 * s); y <= Math.round(cy - 0.5 * s); y += 1) for (let x = Math.round(cx - 1.5 * s); x <= Math.round(cx + 1.5 * s); x += 1) {
      if (x >= 0 && y >= 0 && x < 1024 && y < 1024 && drawn.bits[y * 1024 + x]) wideBand.rgba.set([20, 20, 30, 255], (y * 1024 + x) * 4);
    }
    const wideCut = cutHeadOff(wideBand, drawn, within);
    assert.equal(wideCut, null, wideCut ? `wide split unexpectedly returned cut: faces=${wideCut.faces}, chin=${wideCut.chin}` : '');
  },

  leftFacingAndOtherTemplatesRespectOrientation() {
    const posed = posedTemplate('205张让'), { doc, frame, images } = posed, original = images.get('tou');
    const customTemplate = (faces) => ({ ...posed.template, templateId: 'custom-test', custom: { name: '测试', code: '', createdAt: '', updatedAt: '', kinds: { tou: 'head' }, idleAnimation: 'idle', faces, selfCheck: { ok: true, maxAlphaDelta: 0, maxRgbDelta: 0, failedRegions: [] }, weapon: { ok: false, reason: 'no-weapon' } } });
    assert.equal(templateFacing('205张让'), 'right');
    assert.equal(templateFacing('unknown-template-id'), null);
    assert.equal(templateFacing(customTemplate('left')), 'left');
    assert.equal(templateFacing(customTemplate('other')), null);
    assert.equal(headGauge(customTemplate('other'), doc, 'tou', original), null);
    const leftGauge = headGauge(customTemplate('left'), doc, 'tou', original);
    assert.equal(leftGauge?.facing, 'left');
    assert.ok(leftGauge.eyes[0][0] + leftGauge.eyes[1][0] > 2 * leftGauge.chin[0], 'left-facing eye midpoint sits right of chin');
    // Manual flip always mirrors in place, even when the head already matches the template's facing.
    const PINK = [255, 0, 170], plain = makeImage(1024, 1024, (x, y) => { const at = (y * 1024 + x) * 4, a = frame.guide.rgba[at + 3] / 255; return [...PINK.map((value, k) => Math.round(frame.guide.rgba[at + k] * a + value * (1 - a))), 255]; });
    assert.equal(straightenHead({ template: posed.template, doc, frame, pose: plain, originals: images }, { turn: false, mode: 'manual' }).image, null);
    const manualFlipped = straightenHead({ template: posed.template, doc, frame, pose: plain, originals: images }, { turn: true, mode: 'manual' });
    assert.ok(manualFlipped?.turned && manualFlipped.image && !manualFlipped.enlarged);
    // An 'other' custom template never auto-flips even in auto mode.
    const otherRes = straightenHead({ template: customTemplate('other'), doc, frame, pose: plain, originals: images }, { turn: false, mode: 'auto' });
    assert.equal(otherRes, null);
  },

  paleSmallFaceInBigFluffyHairIsEnlargedOntoChin() {
    const posed = posedTemplate('205张让'), { doc, images } = posed, original = images.get('tou');
    const customRight = {
      ...posed.template,
      templateId: 'custom-pale-hair-test',
      custom: {
        name: '测试',
        code: '',
        createdAt: '',
        updatedAt: '',
        kinds: { tou: 'head' },
        idleAnimation: 'idle',
        faces: 'right',
        selfCheck: { ok: true, maxAlphaDelta: 0, maxRgbDelta: 0, failedRegions: [] },
        weapon: { ok: false, reason: 'no-weapon' },
      },
    };
    const gauge = headGauge(customRight, doc, 'tou', original);
    assert.ok(gauge && gauge.faceSize && gauge.faceSize > 0, 'custom template headGauge measures faceSize');
    const placement = headPlacement(original);
    const bigHairR = 1.15 * gauge.radius;
    const smallPaleR = (0.68 * gauge.faceSize) / Math.sqrt(Math.PI);
    const [cx, cy] = gauge.chin;
    const paleSkin = [242, 224, 222];
    const darkHair = [60, 42, 34];
    const bigHairSmallFace = makeImage(placement.width, placement.height, (x, y) => {
      const px = x + placement.offsetX, py = y + placement.offsetY;
      if (Math.hypot(px - cx, py - (cy - 0.9 * smallPaleR)) <= smallPaleR) return [...paleSkin, 255];
      if (Math.hypot(px - (cx - 0.1 * gauge.skull), py - (cy - 1.85 * gauge.skull)) <= bigHairR) return [...darkHair, 255];
      return [0, 0, 0, 0];
    });
    const fit = fitHead(bigHairSmallFace, placement, gauge);
    assert.ok(fit && fit.scale > 1.2, `expected big-hair small-pale-face enlargement > 1.2 (got ${fit?.scale})`);
  },
});
