#!/usr/bin/env node
// Weapon-shape Tasks 4–6, 8: which templates can take a new weapon, the skeleton and atlas rewrite,
// the weapon canvas and cut-out, and the final output played through the pixi-spine runtime.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { codeRoot, readDistCatalog, runTests, templateAssetRoot } from './reskin-test-lib.mjs';
import { buildShapedOutput } from '../src/modules/reskin/core/shapedOutput.ts';
import { deformTargets, readSkel, refString, writeSkel } from '../src/modules/reskin/skel/codec.ts';
import * as weaponSkeletonModule from '../src/modules/reskin/core/weaponSkeleton.ts';
import {
  analyzeWeaponTarget,
  auditWeaponRigidity,
  replaceWeapon,
  weaponGrip,
  weaponImageAffine,
} from '../src/modules/reskin/core/weaponSkeleton.ts';
import { meshSetupPointsInBone } from '../src/modules/reskin/skel/pose.ts';
import { RESKIN_PRESETS } from '../src/modules/reskin/core/presets.generated.ts';
import { ATLAS_MAX_SIDE, parseAtlasText, repackAtlas, writeAtlasText } from '../src/modules/reskin/core/atlasWrite.ts';
import { channelDistance, createImage, readRect } from '../src/modules/reskin/core/image.ts';
import { resizeRgba } from '../src/modules/reskin/core/resample.ts';
import * as weaponImageModule from '../src/modules/reskin/core/weaponImage.ts';
import { WEAPON_EXPANSION, extractWeapon, fakeRepaintWeapon, planWeaponCanvas, renderWeaponCanvas } from '../src/modules/reskin/core/weaponImage.ts';
import { loadDistTemplate } from './reskin-test-lib.mjs';

const templates = readDistCatalog().templates;
const atlasTextOf = (template) => fs.readFileSync(path.join(templateAssetRoot, template.templateId, template.version, ...template.runtimeSets[0].atlasPath.split('/')), 'utf8');
const solidImage = (width, height, rgba) => createImage(width, height, rgba);
const same = (a, b) => a.width === b.width && a.height === b.height && Buffer.from(a.rgba).equals(Buffer.from(b.rgba));
// ---- pixi-spine 3.8 in Node, in Spine's own y-up space, without textures ----
globalThis.self ??= globalThis; globalThis.window ??= globalThis;
const quiet = console.error; console.error = (...args) => { if (!String(args[0]).includes('3.8.75 is deprecated')) quiet(...args); };
const npm = (...parts) => pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', ...parts)).href;
const spine = await import(npm('@pixi-spine', 'runtime-3.8', 'lib', 'index.mjs'));
const spineBase = await import(npm('@pixi-spine', 'base', 'lib', 'index.mjs'));
spineBase.settings.yDown = false;
const loader = {
  newRegionAttachment: (_s, name, p) => Object.assign(new spine.RegionAttachment(name), { path: p }),
  newMeshAttachment: (_s, name, p) => Object.assign(new spine.MeshAttachment(name), { path: p }),
  newBoundingBoxAttachment: (_s, name) => new spine.BoundingBoxAttachment(name),
  newPathAttachment: (_s, name) => new spine.PathAttachment(name),
  newPointAttachment: (_s, name) => new spine.PointAttachment(name),
  newClippingAttachment: (_s, name) => new spine.ClippingAttachment(name),
};
function pixiSkeleton(bytes) {
  const skeleton = new spine.Skeleton(new spine.SkeletonBinary(loader).readSkeletonData(bytes));
  skeleton.setToSetupPose(); skeleton.updateWorldTransform();
  return skeleton;
}
/** Applies every animation of `a` (and the same one of `b`) at `samples` evenly spaced times. */
function forEachSample(a, b, visit, samples = 3) {
  for (const animation of a.data.animations) {
    const other = b.data.findAnimation(animation.name);
    for (let i = 0; i < samples; i += 1) {
      const time = animation.duration * i / Math.max(1, samples - 1);
      for (const [skeleton, anim] of [[a, animation], [b, other]]) {
        skeleton.setToSetupPose();
        anim.apply(skeleton, 0, time, false, [], 1, 0, 0); // MixBlend.setup, MixDirection.mixIn
        skeleton.updateWorldTransform();
      }
      visit(time, animation.name);
    }
  }
}
/** A region attachment's four corners in world space (pixi stores the bone matrix with b and c swapped). */
function regionWorldCorners(m, att) {
  const r = att.rotation * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
    const lx = sx * att.width / 2 * att.scaleX, ly = sy * att.height / 2 * att.scaleY;
    const x = att.x + lx * cos - ly * sin, y = att.y + lx * sin + ly * cos;
    return [m.a * x + m.c * y + m.tx, m.b * x + m.d * y + m.ty];
  });
}
function distanceToQuad([px, py], quad) {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i, i += 1) {
    const [xi, yi] = quad[i], [xj, yj] = quad[j];
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
  }
  if (inside) return 0;
  return Math.min(...quad.map(([ax, ay], i) => {
    const [bx, by] = quad[(i + 1) % 4], dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }));
}
/** Page and region names as pixi-spine's own atlas reader sees them (fake page textures). */
function pixiAtlasNames(text) {
  const atlas = new spineBase.TextureAtlas();
  atlas.addSpineAtlas(text, (pageName, done) => done({ width: 1, height: 1, valid: true, on() {}, once() {}, scaleMode: 0, mipmap: 0, alphaMode: 0, setStyle() {} }), null);
  return { pages: atlas.pages.map((page) => page.name), regions: atlas.regions.map((region) => region.name) };
}
/** The offline mode's weapon for a template, built into a new skeleton, atlas and page. */
function fakeWeaponOutput(id) {
  const template = byId(id), target = RESKIN_PRESETS[id].weapon.target, loaded = loadDistTemplate(id);
  const region = regionOf(template, target.regionName);
  const original = loaded.loadOriginals().get(target.regionName);
  const plan = planWeaponCanvas(target.regionName, original, '#22cc44');
  const extracted = extractWeapon(plan, fakeRepaintWeapon(plan, original));
  const output = buildShapedOutput({
    skelBytes: skelBytes(template), atlasText: atlasTextOf(template), pagesPma: [loaded.loadPagePma()],
    weapon: { target, original: { width: region.originalWidth, height: region.originalHeight }, image: extracted.image, placement: extracted.placement },
  });
  return { output, target };
}

/** A canvas of the plan's background with a solid polygon; points are fractions of the slot (may reach outside it). */
function drawPolygon(plan, points) {
  const [slot] = plan.slots;
  const canvas = solidImage(plan.width, plan.height, [0x22, 0xcc, 0x44, 255]);
  const mask = new Uint8Array(plan.width * plan.height);
  const poly = points.map(([fx, fy]) => [slot.x + fx * slot.width, slot.y + fy * slot.height]);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let y = 0; y < plan.height; y += 1) for (let x = 0; x < plan.width; x += 1) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y + 0.5) !== (yj > y + 0.5) && x + 0.5 < (xj - xi) * (y + 0.5 - yi) / (yj - yi) + xi) inside = !inside;
    }
    if (!inside) continue;
    mask[y * plan.width + x] = 1; canvas.rgba.set([150, 60, 30, 255], (y * plan.width + x) * 4);
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return { canvas, mask, bbox: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } };
}
const byId = (id) => templates.find((template) => template.templateId === id);
const skelBytes = (template) => new Uint8Array(fs.readFileSync(path.join(templateAssetRoot, template.templateId, template.version, ...template.runtimeSets[0].skeletonPath.split('/'))));
const regionOf = (template, name) => template.runtimeSets[0].parts.find((part) => part.regionName === name).region;
const attachmentOf = (doc, use) => doc.skins[use.skin].slots.find((group) => group.slot === use.slot).entries.find((entry) => refString(doc, entry.key) === use.attachment).attachment;
/** Region attachment corners in its slot bone's space, for image pixel corners given in the image's own pixels (y down). */
function regionPoint(att, imageWidth, imageHeight, px, py) {
  const kx = att.width / imageWidth, ky = att.height / imageHeight;
  const lx = (px - imageWidth / 2) * kx * att.scaleX, ly = (imageHeight / 2 - py) * ky * att.scaleY;
  const r = att.rotation * Math.PI / 180;
  return [att.x + lx * Math.cos(r) - ly * Math.sin(r), att.y + lx * Math.sin(r) + ly * Math.cos(r)];
}
const close = (a, b, tolerance, label) => assert.ok(Math.abs(a[0] - b[0]) <= tolerance && Math.abs(a[1] - b[1]) <= tolerance, `${label}: ${a} vs ${b}`);

await runTests({
  targetsMatchSurvey() {
    const results = Object.fromEntries(templates.map((template) => [template.templateId, analyzeWeaponTarget(template, skelBytes(template))]));
    for (const [id, result] of Object.entries(results)) console.log(`  ${id}: ${result.ok ? `ok ${result.target.regionName} ${result.target.uses.map((use) => use.kind).join(',')}` : result.reason}`);
    for (const id of ['217双刀兵', '222短刀兵', '506魔神张角', '6014蔡文姬', '6018董卓', '6019甄姬', '6025关羽', '6028吕布']) {
      assert.ok(results[id].ok, `${id} should pass 4-gate rigid weapon audit`);
    }
    assert.ok(results['217双刀兵'].ok && results['217双刀兵'].target.uses.length === 4 && results['217双刀兵'].target.uses.every((use) => use.kind === 'region'), '217: 4 region uses');
    for (const id of ['222短刀兵', '6028吕布']) assert.ok(results[id].ok && results[id].target.uses.length === 3 && results[id].target.uses.every((use) => use.kind === 'region'), `${id}: 3 region uses`);
    for (const id of ['216火攻兵1', '500魔神张飞', '6013孙尚香']) assert.equal(results[id].ok ? 'ok' : results[id].reason, 'multi-part', id);
    for (const id of ['205张让', '501魔神诸葛亮', '505魔神马超']) assert.equal(results[id].ok ? 'ok' : results[id].reason, 'not-rigid-grip', id);
    for (const id of ['6020貂蝉', '主角1', '主角2']) assert.equal(results[id].ok ? 'ok' : results[id].reason, 'deforming-mesh', id);
    for (const [id, result] of Object.entries(results)) {
      assert.ok(result.ok || ['multi-part', 'not-rigid-grip', 'deforming-mesh'].includes(result.reason), `${id}: ${result.reason}`);
    }
  },
  fourGateAuditProtectsDeformingAndMultiBoneWeaponsAcrossAllLibraries() {
    // 1. Shipped dist mesh weapons that bend or deform must remain protected under mesh_preserving_repaint:
    //    repacking the weapon texture without calling `replaceWeapon` preserves 100% of mesh vertices & deform keyframes.
    for (const id of ['205张让', '6020貂蝉', '主角1']) {
      const tpl = byId(id);
      const rawBytes = skelBytes(tpl);
      const audit = auditWeaponRigidity(tpl, rawBytes, { fullMetrics: true });
      assert.equal(audit.result.ok, false, `${id} protected by 4-gate audit`);
      assert.ok(audit.maxWorldResidual > 1.5 || audit.minFullControlBoneShare < 1, `${id} exhibits non-rigid motion`);
      const loaded = loadDistTemplate(id);
      const wpnName = audit.regionName;
      const origImg = loaded.loadOriginals().get(wpnName);
      const repainted = solidImage(origImg.width, origImg.height, [180, 90, 240, 255]);
      const output = buildShapedOutput({
        skelBytes: rawBytes,
        atlasText: atlasTextOf(tpl),
        pagesPma: [loaded.loadPagePma()],
        widened: [],
        weapon: null,
        parts: new Map([[wpnName, repainted]]),
      });
      assert.ok(Buffer.from(output.skeleton).equals(Buffer.from(rawBytes)), `${id}: mesh_preserving_repaint keeps 100% original skeleton bytes & deform timelines`);
      const skelA = pixiSkeleton(rawBytes);
      const skelB = pixiSkeleton(output.skeleton);
      forEachSample(skelA, skelB, () => {
        for (let s = 0; s < skelA.slots.length; s += 1) {
          const attA = skelA.slots[s].getAttachment();
          const attB = skelB.slots[s].getAttachment();
          if (attA instanceof spine.MeshAttachment && attB instanceof spine.MeshAttachment) {
            const va = new Float32Array(attA.worldVerticesLength);
            const vb = new Float32Array(attB.worldVerticesLength);
            attA.computeWorldVertices(skelA.slots[s], 0, va.length, va, 0, 2);
            attB.computeWorldVertices(skelB.slots[s], 0, vb.length, vb, 0, 2);
            for (let k = 0; k < va.length; k += 1) {
              assert.equal(va[k], vb[k], `${id} mesh vertex ${k} zero drift`);
            }
          }
        }
      }, 5);
    }

    // 2. When custom templates (`assets/templates/custom-*`) are present locally, assert all 9 known deforming/multi-bone
    //    custom templates are strictly protected and their persisted `custom.weapon` cache matches `analyzeWeaponTarget`.
    const customRoot = path.resolve(codeRoot, '..', 'assets', 'templates');
    if (fs.existsSync(customRoot)) {
      const protectedKeys = new Map([
        ['502魔神司马懿', 'deforming-mesh'],
        ['502魔神司马懿-tx', 'deforming-mesh'],
        ['主角召唤（蓝色）', 'deforming-mesh'],
        ['6029周瑜', 'deforming-mesh'],
        ['6009沙摩柯', 'not-rigid-grip'],
        ['6001廖化', 'deforming-mesh'],
        ['208曹洪', 'deforming-mesh'],
        ['232李儒', 'deforming-mesh'],
        ['231乐进', 'deforming-mesh'],
      ]);
      let seenProtected = 0;
      for (const entry of fs.readdirSync(customRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith('custom-')) continue;
        const folder = path.join(customRoot, entry.name);
        const metaFile = path.join(folder, 'template.json');
        if (!fs.existsSync(metaFile)) continue;
        const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        const verFile = path.join(folder, 'versions', `${meta.version}.json`);
        if (!fs.existsSync(verFile)) continue;
        const tpl = JSON.parse(fs.readFileSync(verFile, 'utf8'));
        const skelRel = tpl.runtimeSets?.[0]?.skeletonPath?.split('/');
        if (!skelRel) continue;
        const bytes = new Uint8Array(fs.readFileSync(path.join(folder, 'files', ...skelRel)));
        const actual = analyzeWeaponTarget(tpl, bytes);
        assert.deepEqual(tpl.custom.weapon, actual, `${meta.code}${meta.name} persisted custom.weapon must match 4-gate audit`);
        const key = `${meta.code}${meta.name}`;
        if (protectedKeys.has(key)) {
          seenProtected += 1;
          assert.equal(actual.ok, false, `${key} must be protected`);
          assert.equal(actual.reason, protectedKeys.get(key), `${key} expected reason ${protectedKeys.get(key)}`);
        }
      }
      if (seenProtected > 0) {
        assert.equal(seenProtected, protectedKeys.size, `verified all ${protectedKeys.size} high-risk custom weapon templates`);
      }
    }
  },
  presetsRecordWeaponTarget() {
    for (const template of templates) assert.deepEqual(RESKIN_PRESETS[template.templateId].weapon, analyzeWeaponTarget(template, skelBytes(template)), template.templateId);
  },
  identityReplacementKeepsBytes() {
    const template = byId('6028吕布'), bytes = skelBytes(template);
    const result = analyzeWeaponTarget(template, bytes); assert.ok(result.ok);
    const region = regionOf(template, result.target.regionName);
    const original = { width: region.originalWidth, height: region.originalHeight };
    const written = writeSkel(replaceWeapon(readSkel(bytes), result.target, original, { ...original, offsetX: 0, offsetY: 0 }));
    assert.ok(Buffer.from(written).equals(Buffer.from(bytes)), 'same size and place → same bytes');
  },
  sharedWeaponAllUsesMoved() {
    const template = byId('217双刀兵'), bytes = skelBytes(template);
    const result = analyzeWeaponTarget(template, bytes); assert.ok(result.ok);
    const region = regionOf(template, result.target.regionName);
    const w = region.originalWidth, h = region.originalHeight;
    const placement = { width: w * 1.5, height: h, offsetX: -w * 0.25, offsetY: 0 };
    const before = readSkel(bytes), after = replaceWeapon(before, result.target, { width: w, height: h }, placement);
    for (const use of result.target.uses) {
      const oldAtt = attachmentOf(before, use), newAtt = attachmentOf(after, use);
      const corners = [[0, 0], [placement.width, 0], [placement.width, h], [0, h]];
      for (const [px, py] of corners) {
        close(regionPoint(newAtt, placement.width, placement.height, px, py), regionPoint(oldAtt, w, h, px + placement.offsetX, py + placement.offsetY), 1e-3, `slot ${use.slot} corner ${px},${py}`);
      }
    }
  },
  meshWeaponBecomesRigidImage() {
    const template = byId('205张让');
    const rawBytes = skelBytes(template);
    // Gate 1 rejects multi-bone weighted fuchen1 on unmodified 205张让:
    assert.deepEqual(analyzeWeaponTarget(template, rawBytes), { ok: false, reason: 'not-rigid-grip' });

    // Construct an unweighted single-bone version of fuchen1 while keeping its non-zero deform keyframes -> Gate 2 rejects as `deforming-mesh`:
    const singleBoneDoc = readSkel(rawBytes);
    for (const skin of singleBoneDoc.skins) {
      for (const group of skin.slots) {
        for (const entry of group.entries) {
          if (refString(singleBoneDoc, entry.key) !== 'fuchen1' || entry.attachment.type !== 'mesh') continue;
          const slotBone = singleBoneDoc.slots[group.slot].bone;
          const localPts = meshSetupPointsInBone(singleBoneDoc, entry.attachment, slotBone, slotBone);
          entry.attachment.vertices = { weighted: false, xy: localPts.flatMap(([x, y]) => [x, y]) };
        }
      }
    }
    assert.deepEqual(analyzeWeaponTarget(template, writeSkel(singleBoneDoc)), { ok: false, reason: 'deforming-mesh' });

    // Once deform timelines on fuchen1 are also absent (a genuinely rigid single-bone zero-deform mesh), all 4 gates pass
    // and `replaceWeapon` converts the mesh into an exact `SkelRegion` while keeping all other deform timelines intact:
    const rigidMeshDoc = structuredClone(singleBoneDoc);
    for (const anim of rigidMeshDoc.animations) {
      for (const df of anim.deform) {
        for (const sl of df.slots) {
          sl.attachments = sl.attachments.filter((att) => refString(rigidMeshDoc, att.key) !== 'fuchen1');
        }
        df.slots = df.slots.filter((sl) => sl.attachments.length > 0);
      }
      anim.deform = anim.deform.filter((df) => df.slots.length > 0);
    }
    const rigidBytes = writeSkel(rigidMeshDoc);
    const result = analyzeWeaponTarget(template, rigidBytes);
    assert.ok(result.ok, 'genuinely rigid single-bone zero-deform mesh passes 4-gate audit');
    const region = regionOf(template, result.target.regionName);
    const w = region.originalWidth, h = region.originalHeight;
    const before = readSkel(rigidBytes), use = result.target.uses[0];
    const affine = weaponImageAffine(before, use, { width: w, height: h });
    const after = replaceWeapon(before, result.target, { width: w, height: h }, { width: w, height: h, offsetX: 0, offsetY: 0 });
    const att = attachmentOf(after, use);
    assert.equal(att.type, 'region');
    const map = ([px, py]) => [affine[0] * px + affine[1] * py + affine[2], affine[3] * px + affine[4] * py + affine[5]];
    const unitsPerPixel = Math.sqrt(Math.abs(affine[0] * affine[4] - affine[1] * affine[3]));
    for (const corner of [[0, 0], [w, 0], [w, h], [0, h]]) close(regionPoint(att, w, h, ...corner), map(corner), unitsPerPixel, `corner ${corner}`);
    const names = (doc) => doc.animations.flatMap(deformTargets).map((target) => refString(doc, target.key));
    assert.deepEqual(names(after), names(before), 'other deform timelines kept intact');
    assert.ok(readSkel(writeSkel(after)), 'rewritten skeleton reads back');
  },
  atlasTextRoundTrips() {
    for (const template of templates) {
      const text = atlasTextOf(template);
      assert.equal(writeAtlasText(parseAtlasText(text)), text, template.templateId);
    }
  },
  repackKeepsEveryOtherRegionPixelExact() {
    const template = byId('205张让');
    const before = parseAtlasText(atlasTextOf(template));
    const page = loadDistTemplate('205张让').loadPagePma();
    const region = regionOf(template, 'fuchen1');
    const weapon = solidImage(Math.round(region.originalWidth * 1.6), Math.round(region.originalHeight * 1.6), [200, 40, 40, 255]);
    const result = repackAtlas({ doc: before, pagesPma: [page], replace: [{ name: 'fuchen1', image: weapon }] });
    const placed = result.doc.pages.flatMap((p, pageIndex) => p.regions.map((r) => ({ ...r, pageIndex })));
    assert.equal(placed.filter((r) => r.name === 'fuchen1').length, 1, 'weapon placed once');
    const old = new Map(before.pages[0].regions.map((r) => [r.name, r]));
    for (const r of placed) {
      const target = result.pagesPma[r.pageIndex];
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.packedWidth <= target.width && r.y + r.packedHeight <= target.height, `${r.name} inside its page`);
      if (r.name === 'fuchen1') { assert.equal(r.packedWidth, weapon.width); assert.equal(r.packedHeight, weapon.height); assert.ok(same(readRect(target, r.x, r.y, r.packedWidth, r.packedHeight), weapon), 'weapon pixels'); continue; }
      const o = old.get(r.name);
      assert.ok(same(readRect(target, r.x, r.y, r.packedWidth, r.packedHeight), readRect(page, o.x, o.y, o.packedWidth, o.packedHeight)), `${r.name} pixels unchanged`);
    }
    for (const a of placed) for (const b of placed) {
      if (a === b || a.pageIndex !== b.pageIndex) continue;
      assert.ok(a.x + a.packedWidth <= b.x || b.x + b.packedWidth <= a.x || a.y + a.packedHeight <= b.y || b.y + b.packedHeight <= a.y, `${a.name} overlaps ${b.name}`);
    }
    assert.ok(result.pagesPma.every((p) => p.width <= ATLAS_MAX_SIDE && p.height <= ATLAS_MAX_SIDE), 'pages within 2048');
  },
  aPartThatMovesLeavesTheOneSharingItsPicture() {
    // Spine packs equal pictures once, under both names: here the soles of 主角1.
    const template = byId('主角1'), before = parseAtlasText(atlasTextOf(template)), page = loadDistTemplate('主角1').loadPagePma(), at = (doc, name) => doc.pages[0].regions.find((r) => r.name === name);
    const [left, right] = ['b_jiao_01', 'b_jiao_02'].map((name) => at(before, name));
    assert.deepEqual([left.x, left.y], [right.x, right.y], 'they share a rectangle');
    const result = repackAtlas({ doc: before, pagesPma: [page], replace: [{ name: 'b_jiao_01', image: solidImage(60, 60, [200, 40, 40, 255]) }] }), stays = at(result.doc, 'b_jiao_02');
    assert.ok(same(readRect(result.pagesPma[0], stays.x, stays.y, stays.packedWidth, stays.packedHeight), readRect(page, right.x, right.y, right.packedWidth, right.packedHeight)), 'the other keeps its picture');
    // With both gone, their place is cleared and free.
    const both = repackAtlas({ doc: before, pagesPma: [page], replace: ['b_jiao_01', 'b_jiao_02'].map((name) => ({ name, image: solidImage(1500, 1500, [200, 40, 40, 255]) })) });
    assert.ok(readRect(both.pagesPma[0], right.x, right.y, right.packedWidth, right.packedHeight).rgba.every((value) => value === 0) || both.doc.pages[0].regions.some((r) => r.packedWidth === 1500), 'cleared');
  },
  overflowAddsSecondPage() {
    const template = byId('205张让');
    const before = parseAtlasText(atlasTextOf(template));
    const weapon = solidImage(1900, 1900, [10, 200, 10, 255]);
    const result = repackAtlas({ doc: before, pagesPma: [loadDistTemplate('205张让').loadPagePma()], replace: [{ name: 'fuchen1', image: weapon }] });
    assert.equal(result.doc.pages.length, 2);
    assert.equal(result.doc.pages[1].name, 'enemy_0205_2.png');
    assert.ok(result.doc.pages[1].regions.some((r) => r.name === 'fuchen1'), 'weapon on page 2');
    assert.ok(!result.doc.pages[0].regions.some((r) => r.name === 'fuchen1'), 'old weapon gone from page 1');
    const text = writeAtlasText(result.doc);
    assert.ok(text.includes('\nenemy_0205.png\n') && text.includes('\nenemy_0205_2.png\nsize: 1900,1900\n'), 'both pages declared');
    assert.equal(result.pagesPma[1].width, 1900);
  },
  canvasLeavesRoomAroundGrip() {
    // A new weapon k times the template's, held at the same grip, must fit on the canvas: k >= 2.2
    // (>= 1.8 for weapons so long that the canvas is capped by the atlas page size). Nothing cut out of the
    // canvas may come back larger than one atlas page.
    for (const template of templates) {
      const preset = RESKIN_PRESETS[template.templateId].weapon;
      if (!preset.ok) continue;
      const region = regionOf(template, preset.target.regionName);
      const W = region.originalWidth, H = region.originalHeight;
      const doc = readSkel(skelBytes(template));
      const [a, b, c, d, e, f] = weaponImageAffine(doc, preset.target.uses[0], { width: W, height: H });
      const det = a * e - b * d;
      const grip = { x: Math.min(W, Math.max(0, (-c * e + b * f) / det)), y: Math.min(H, Math.max(0, (d * c - a * f) / det)) };
      const plan = planWeaponCanvas(preset.target.regionName, solidImage(W, H, [90, 90, 90, 255]), '#22cc44', grip);
      const id = template.templateId;
      assert.ok(['1536x1024', '1024x1536', '1024x1024'].includes(`${plan.width}x${plan.height}`), `${id}: size`);
      assert.equal(plan.slots.length, 1);
      const [slot] = plan.slots;
      assert.ok(slot.x >= 0 && slot.y >= 0 && slot.x + slot.width <= plan.width && slot.y + slot.height <= plan.height, `${id}: template weapon inside canvas`);
      assert.ok(plan.scale > 0 && plan.scale <= 4, `${id}: scale ${plan.scale}`);
      assert.ok(plan.width / plan.scale <= ATLAS_MAX_SIDE + 1 && plan.height / plan.scale <= ATLAS_MAX_SIDE + 1, `${id}: canvas ${plan.width}x${plan.height} at ${plan.scale} exceeds one atlas page`);
      const gx = slot.x + grip.x * plan.scale, gy = slot.y + grip.y * plan.scale;
      const fits = Math.min(
        grip.x > 0 ? gx / (grip.x * plan.scale) : Infinity, W - grip.x > 0 ? (plan.width - gx) / ((W - grip.x) * plan.scale) : Infinity,
        grip.y > 0 ? gy / (grip.y * plan.scale) : Infinity, H - grip.y > 0 ? (plan.height - gy) / ((H - grip.y) * plan.scale) : Infinity);
      const capped = Math.max(W, H) * 2.2 > ATLAS_MAX_SIDE;
      assert.ok(fits >= (capped ? 1.8 : 2.2), `${id}: a weapon ${fits.toFixed(2)}× the template's fits around the grip`);
    }
  },
  weaponCanvasShowsOnlyGripGuide() {
    // The old weapon is not on the canvas (the model would redraw it); only a faint grip ring and a line
    // along the weapon, in a tone the cut-out treats as background, so they can never become the weapon.
    for (const template of templates) {
      const preset = RESKIN_PRESETS[template.templateId].weapon;
      if (!preset.ok) continue;
      const id = template.templateId, name = preset.target.regionName;
      const original = loadDistTemplate(id).loadOriginals().get(name);
      const grip = { x: original.width * 0.3, y: original.height * 0.6 };
      const plan = planWeaponCanvas(name, original, '#21d921', grip);
      const canvas = renderWeaponCanvas(plan, original);
      const background = [0x21, 0xd9, 0x21];
      let guide = 0, far = 0;
      for (let i = 0; i < canvas.rgba.length; i += 4) { const d = channelDistance(canvas.rgba, i, background); if (d >= 48) far += 1; else if (d >= 20) guide += 1; }
      assert.equal(far, 0, `${id}: ${far} pixels a cut-out would keep`);
      assert.ok(guide >= canvas.width * canvas.height * 0.001, `${id}: guide visible (${guide} pixels)`);
      assert.equal(extractWeapon(plan, canvas), null, `${id}: nothing to cut out of the empty canvas`);
      const [slot] = plan.slots, gx = Math.round(slot.x + grip.x * plan.scale), gy = Math.round(slot.y + grip.y * plan.scale);
      assert.ok(channelDistance(canvas.rgba, (gy * canvas.width + gx) * 4, background) >= 20, `${id}: the grip is marked`);
    }
  },
  guideRunsAlongTheWeapon() {
    for (const [id, along] of [['6028吕布', 'x'], ['222短刀兵', 'y']]) {
      const name = RESKIN_PRESETS[id].weapon.target.regionName;
      const original = loadDistTemplate(id).loadOriginals().get(name);
      const plan = planWeaponCanvas(name, original, '#21d921', { x: original.width / 2, y: original.height / 2 });
      assert.ok(plan.guide, `${id}: plan carries the guide`);
      const [slot] = plan.slots, toImage = ([x, y]) => [(x - slot.x) / plan.scale, (y - slot.y) / plan.scale];
      const [from, to] = [toImage(plan.guide.from), toImage(plan.guide.to)];
      for (const [x, y] of [from, to]) assert.ok(x >= -3 && y >= -3 && x <= original.width + 3 && y <= original.height + 3, `${id}: guide end ${x},${y} on the weapon`);
      const span = along === 'x' ? Math.abs(to[0] - from[0]) : Math.abs(to[1] - from[1]);
      const long = along === 'x' ? original.width : original.height;
      assert.ok(span >= long * 0.8, `${id}: guide spans ${span.toFixed(0)} of ${long}`);
    }
  },
  guideFollowsTheHandle() {
    // 506魔神张角 holds a staff angled ~ -56° in image space; 6014蔡文姬 holds a flute along ~ -164°; 222短刀兵 holds a blade ~ -89°.
    for (const [id, expected] of [['506魔神张角', -56], ['6014蔡文姬', -164], ['222短刀兵', -89]]) {
      const target = RESKIN_PRESETS[id].weapon.target;
      const original = loadDistTemplate(id).loadOriginals().get(target.regionName);
      const plan = planWeaponCanvas(target.regionName, original, '#21d921', weaponGrip(readSkel(skelBytes(byId(id))), target, original));
      const angle = Math.atan2(plan.guide.to[1] - plan.guide.from[1], plan.guide.to[0] - plan.guide.from[0]) * 180 / Math.PI;
      const off = (((angle - expected) % 180) + 180) % 180;
      assert.ok(Math.min(off, 180 - off) <= 10, `${id}: guide at ${angle.toFixed(0)}°, bone at ${expected}°`);
    }
  },
  weaponLengthAlongMeasuresTheAxis() {
    const { weaponLengthAlong } = weaponImageModule;
    assert.equal(typeof weaponLengthAlong, 'function', 'weaponLengthAlong exported');
    const bar = solidImage(100, 20, [90, 50, 30, 255]);
    const near = (value, expected, label) => assert.ok(Math.abs(value - expected) <= 1.5, `${label}: ${value} vs ${expected}`);
    near(weaponLengthAlong(bar, { width: 100, height: 20, offsetX: 0, offsetY: 0 }, [1, 0]), 100, 'along x');
    near(weaponLengthAlong(bar, { width: 200, height: 40, offsetX: -10, offsetY: 0 }, [1, 0]), 200, 'placed twice as big');
    near(weaponLengthAlong(bar, { width: 100, height: 20, offsetX: 0, offsetY: 0 }, [0, 1]), 20, 'across');
  },
  scalePlacementKeepsGrip() {
    const { scalePlacementAboutGrip } = weaponImageModule;
    assert.equal(typeof scalePlacementAboutGrip, 'function', 'scalePlacementAboutGrip exported');
    const placement = { width: 100, height: 40, offsetX: -20, offsetY: 5 }, grip = { x: 10, y: 15 };
    const scaled = scalePlacementAboutGrip(placement, grip, 1.5);
    assert.ok(Math.abs(scaled.width - 150) < 1e-9 && Math.abs(scaled.height - 60) < 1e-9, JSON.stringify(scaled));
    const at = (p) => [(grip.x - p.offsetX) / p.width, (grip.y - p.offsetY) / p.height];
    assert.ok(at(scaled).every((value, index) => Math.abs(value - at(placement)[index]) < 1e-9), 'the grip stays at the same spot on the weapon');
  },
  autoLengthIsClamped() {
    const { autoLengthFactor } = weaponImageModule;
    assert.equal(typeof autoLengthFactor, 'function', 'autoLengthFactor exported');
    assert.equal(autoLengthFactor(100, 10), 4); assert.equal(autoLengthFactor(10, 100), 0.25); assert.equal(autoLengthFactor(100, 80), 1.25);
    assert.equal(autoLengthFactor(100, 0), 1, 'nothing measured: no change');
  },
  weaponSpanMeasuresTheWholeWeapon() {
    const { weaponSpan } = weaponImageModule;
    assert.equal(typeof weaponSpan, 'function', 'weaponSpan exported');
    const near = (value, expected, label) => assert.ok(Math.abs(value - expected) <= expected * 0.02 + 1.5, `${label}: ${value} vs ${expected}`);
    const box = (image, scale = 1) => ({ width: image.width * scale, height: image.height * scale, offsetX: -7, offsetY: 12 });
    const bar = solidImage(100, 20, [90, 50, 30, 255]), slanted = createImage(120, 120);
    for (let i = 10; i < 110; i += 1) for (let k = -2; k <= 2; k += 1) slanted.rgba.set([90, 50, 30, 255], (i * 120 + i + k) * 4);
    near(weaponSpan(bar, box(bar)), Math.hypot(100, 20), 'corner to corner');
    near(weaponSpan(bar, box(bar, 2)), 2 * Math.hypot(100, 20), 'placed twice as big');
    near(weaponSpan(slanted, box(slanted)), 100 * Math.SQRT2, 'a slanted stick');
    assert.equal(weaponSpan(createImage(5, 5), box(createImage(5, 5))), 0, 'nothing there');
  },
  wideWeaponsAreMatchedByTheirWholeSize() {
    const { weaponFitter, weaponSpan } = weaponImageModule;
    assert.equal(typeof weaponFitter, 'function', 'weaponFitter exported');
    for (const { templateId: id } of templates) {
      const preset = RESKIN_PRESETS[id].weapon;
      if (!preset.ok) continue;
      const original = loadDistTemplate(id).loadOriginals().get(preset.target.regionName), grip = weaponGrip(readSkel(skelBytes(byId(id))), preset.target, original);
      const template = weaponSpan(original, { width: original.width, height: original.height, offsetX: 0, offsetY: 0 });
      const side = Math.ceil(template * 0.6), half = side / 2, stick = createImage(side, side), ux = grip.dirX, uy = grip.dirY;
      for (let y = 0; y < side; y += 1) for (let x = 0; x < side; x += 1) { const dx = x + 0.5 - half, dy = y + 0.5 - half; if (Math.abs(dx * ux + dy * uy) <= template / 4 && Math.abs(dy * ux - dx * uy) <= 2) stick.rgba.set([90, 50, 30, 255], (y * side + x) * 4); }
      const drawn = { original, image: stick, placement: { width: side, height: side, offsetX: grip.x - half, offsetY: grip.y - half }, grip };
      const whole = weaponFitter({ ...drawn, bySpan: true })(100, 0).placement, along = weaponFitter({ ...drawn, bySpan: false })(100, 0).placement;
      const size = weaponSpan(stick, whole);
      assert.ok(Math.abs(size / template - 1) < 0.02, `${id}: ${size.toFixed(0)} px for the template's ${template.toFixed(0)}`);
      const ratio = whole.width / along.width;
      assert.ok(Math.abs(ratio - 1) < 0.07, `${id}: ${ratio.toFixed(2)}× what it was`);
      const doubled = weaponFitter({ ...drawn, bySpan: true })(200, 30);
      assert.ok(Math.abs(doubled.placement.width / whole.width - 2) < 1e-9, 'the size in % comes on top');
      assert.deepEqual(doubled.turn, { degrees: 30, x: grip.x, y: grip.y }, 'turned about the grip');
    }
    // Also verify wide-fan whole-span vs grip-axis sizing explicitly on a wide fan shape (56px along grip, 115px wide):
    const wideFan = createImage(120, 60);
    for (let y = 2; y < 58; y += 1) for (let x = 2; x < 118; x += 1) wideFan.rgba.set([90, 50, 30, 255], (y * 120 + x) * 4);
    const fanGrip = { x: 60, y: 55, dirX: 0, dirY: -1 };
    const fanStick = createImage(80, 80);
    for (let y = 10; y < 70; y += 1) for (let x = 38; x <= 42; x += 1) fanStick.rgba.set([90, 50, 30, 255], (y * 80 + x) * 4);
    const fanDrawn = { original: wideFan, image: fanStick, placement: { width: 80, height: 80, offsetX: 20, offsetY: 15 }, grip: fanGrip };
    const fanWhole = weaponFitter({ ...fanDrawn, bySpan: true })(100, 0).placement;
    const fanAlong = weaponFitter({ ...fanDrawn, bySpan: false })(100, 0).placement;
    assert.ok(fanWhole.width / fanAlong.width > 1.9, `wide fan whole-span ratio ${(fanWhole.width / fanAlong.width).toFixed(2)}×`);

    const image = solidImage(40, 10, [9, 9, 9, 255]), placement = { width: 40, height: 10, offsetX: 5, offsetY: 5 };
    const loose = weaponFitter({ original: image, image, placement, grip: null, bySpan: true })(150, 20);
    assert.deepEqual(loose.placement, { width: 60, height: 15, offsetX: -5, offsetY: 2.5 }, 'no grip known: about its own middle');
    assert.deepEqual(loose.turn, { degrees: 20, x: 25, y: 10 });
  },
  turnedWeaponKeepsTheGrip() {
    // Every slot that shows the weapon, in every template, fixed image or mesh, mirrored or not: the same picture, turned about the grip.
    let uses = 0;
    for (const { templateId: id } of templates) {
      const preset = RESKIN_PRESETS[id].weapon;
      if (!preset.ok) continue;
      const original = loadDistTemplate(id).loadOriginals().get(preset.target.regionName), doc = readSkel(skelBytes(byId(id))), grip = weaponGrip(doc, preset.target, original);
      const size = { width: 90, height: 200 }, hold = [45, 180], placement = { ...size, offsetX: grip.x - hold[0], offsetY: grip.y - hold[1] };
      const still = replaceWeapon(doc, preset.target, original, placement), turned = replaceWeapon(doc, preset.target, original, placement, { degrees: 40, x: grip.x, y: grip.y });
      assert.ok(Buffer.from(writeSkel(replaceWeapon(doc, preset.target, original, placement, { degrees: 0, x: grip.x, y: grip.y }))).equals(Buffer.from(writeSkel(still))), `${id}: not turned`);
      const cos = Math.cos(40 * Math.PI / 180), sin = Math.sin(40 * Math.PI / 180), at = ([a, b, c, d, e, f], [x, y]) => [a * x + b * y + c, d * x + e * y + f];
      for (const use of preset.target.uses) {
        const before = weaponImageAffine(still, use, size), after = weaponImageAffine(turned, use, size);
        for (const [x, y] of [hold, [0, 0], [90, 0], [45, 200]]) {
          // Clockwise on a picture whose y points down.
          const dx = x - hold[0], dy = y - hold[1], expected = at(before, [hold[0] + dx * cos - dy * sin, hold[1] + dx * sin + dy * cos]), now = at(after, [x, y]);
          assert.ok(Math.hypot(now[0] - expected[0], now[1] - expected[1]) < 0.05, `${id} slot ${use.slot}: ${now} instead of ${expected}`);
        }
        uses += 1;
      }
    }
    assert.ok(uses >= 20, `${uses} uses`);
  },
  weaponTurnsClockwiseOnScreen() {
    for (const [id, mirrored] of [['6014蔡文姬', false], ['506魔神张角', false], ['6028吕布', false], ['6028吕布', true]]) {
      const { target } = RESKIN_PRESETS[id].weapon, [use] = target.uses, original = loadDistTemplate(id).loadOriginals().get(target.regionName), doc = readSkel(skelBytes(byId(id)));
      // A template whose hand is mirrored.
      if (mirrored) doc.bones[doc.slots[use.slot].bone].scaleY *= -1;
      const placement = { width: original.width, height: original.height, offsetX: 0, offsetY: 0 }, grip = weaponGrip(doc, target, original);
      const angleOf = (turn) => {
        const skeleton = pixiSkeleton(writeSkel(replaceWeapon(doc, target, original, placement, turn)));
        const [p, q] = regionWorldCorners(skeleton.slots[use.slot].bone.matrix, skeleton.data.skins[use.skin].getAttachment(use.slot, use.attachment));
        return Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI;
      };
      const change = ((angleOf({ degrees: 30, x: grip.x, y: grip.y }) - angleOf(null) + 540) % 360) - 180;
      assert.ok(Math.abs(change + 30) < 0.5, `${id}${mirrored ? ' mirrored' : ''}: turned ${change.toFixed(1)}° (y up, so clockwise is −30)`);
    }
  },
  snapPlacementPutsTheShaftThroughTheGrip() {
    const { snapPlacementToGrip } = weaponImageModule;
    assert.equal(typeof snapPlacementToGrip, 'function', 'snapPlacementToGrip exported');
    // Template: a 100×10 bar along x, held 20 px from its left end (20% along it).
    const template = solidImage(100, 10, [90, 50, 30, 255]), grip = { x: 20, y: 5 };
    // New weapon: a 200 px brush — a thin shaft (rows 15–24) and a head that sticks out upward at the far end —
    // drawn beside the grip (25 px too low) and too far along.
    const brush = createImage(200, 40);
    for (let y = 0; y < 40; y += 1) for (let x = 0; x < 200; x += 1) if ((y >= 15 && y < 25) || (x >= 150 && y < 25)) brush.rgba.set([90, 50, 30, 255], (y * 200 + x) * 4);
    const snapped = snapPlacementToGrip(brush, { width: 200, height: 40, offsetX: 50, offsetY: 10 }, template, grip, [1, 0]);
    assert.equal(snapped.width, 200, 'size unchanged'); assert.equal(snapped.height, 40, 'size unchanged');
    // The grip sits 20% along the new weapon (40 px from its butt) and the shaft's middle row (20) is on the grip line.
    assert.ok(Math.abs(snapped.offsetX - (20 - 40)) <= 1.5, `along: offsetX ${snapped.offsetX}`);
    assert.ok(Math.abs(snapped.offsetY + 20 - 5) <= 1.5, `across: the shaft centre is at ${snapped.offsetY + 20}, the grip at 5`);
  },
  weaponSlotsCoverEveryTemplate() {
    const { weaponSlots } = weaponSkeletonModule;
    assert.equal(typeof weaponSlots, 'function', 'weaponSlots exported');
    for (const template of templates) {
      const doc = readSkel(skelBytes(template)), slots = weaponSlots(template, doc), preset = RESKIN_PRESETS[template.templateId].weapon;
      if (preset.ok) assert.deepEqual(slots, [...new Set(preset.target.uses.map((use) => use.slot))].sort((a, b) => a - b), template.templateId);
      else if (preset.reason === 'multi-part') assert.ok(slots.length > 0, `${template.templateId}: its several weapon parts are found too`);
    }
  },
  extractsKnownShape() {
    const plan = planWeaponCanvas('w', solidImage(120, 40, [90, 90, 90, 255]), '#22cc44');
    const { canvas, mask, bbox } = drawPolygon(plan, [[0.1, 0.2], [0.9, 0.35], [0.85, 0.7], [0.15, 0.6]]);
    const extracted = extractWeapon(plan, canvas);
    assert.ok(extracted, 'found');
    const [slot] = plan.slots;
    assert.ok(Math.abs(extracted.placement.offsetX - (bbox.x - slot.x) / plan.scale) <= 1 && Math.abs(extracted.placement.offsetY - (bbox.y - slot.y) / plan.scale) <= 1, `offset ${JSON.stringify(extracted.placement)}`);
    assert.ok(Math.abs(extracted.placement.width - bbox.w / plan.scale) <= 1 && Math.abs(extracted.placement.height - bbox.h / plan.scale) <= 1, 'size');
    const back = resizeRgba(extracted.image, bbox.w, bbox.h);
    let both = 0, either = 0;
    for (let y = 0; y < bbox.h; y += 1) for (let x = 0; x < bbox.w; x += 1) {
      const a = back.rgba[(y * bbox.w + x) * 4 + 3] > 128, b = mask[(bbox.y + y) * plan.width + bbox.x + x] === 1;
      if (a && b) both += 1; if (a || b) either += 1;
    }
    assert.ok(both / either >= 0.97, `IoU ${both / either}`);
    const background = [0x22, 0xcc, 0x44];
    for (let i = 0; i < extracted.image.rgba.length; i += 4) if (extracted.image.rgba[i + 3] > 0) assert.ok(channelDistance(extracted.image.rgba, i, background) >= 48, 'no background-coloured edge pixels');
    assert.equal(extracted.touchesEdge, false);
  },
  enlargedWeaponKeepsItsDetail() {
    // The model draws the weapon several times larger than the template has it: a weapon shown enlarged is cut finer, at the same place.
    const plan = planWeaponCanvas('w', solidImage(120, 40, [90, 90, 90, 255]), '#22cc44'), canvas = solidImage(plan.width, plan.height, [0x22, 0xcc, 0x44, 255]), [slot] = plan.slots;
    assert.ok(plan.scale >= 3, `scale ${plan.scale}`);
    // Stripes half a template pixel wide: gone at the template's size, there when cut finer.
    const stripe = Math.max(1, Math.round(plan.scale / 2));
    for (let y = slot.y; y < slot.y + slot.height; y += 1) for (let x = slot.x; x < slot.x + slot.width; x += 1) canvas.rgba.set(Math.floor((x - slot.x) / stripe) % 2 ? [250, 240, 250, 255] : [60, 20, 60, 255], (y * canvas.width + x) * 4);
    const contrast = ({ width, height, rgba }) => { let sum = 0, count = 0; const y = height >> 1; for (let x = 4; x < width - 4; x += 1) { sum += Math.abs(rgba[(y * width + x) * 4] - rgba[(y * width + x - 1) * 4]); count += 1; } return sum / count; };
    const plain = extractWeapon(plan, canvas), fine = extractWeapon(plan, canvas, 2), most = extractWeapon(plan, canvas, 99);
    assert.deepEqual(fine.placement, plain.placement, 'the same place'); assert.deepEqual([fine.image.width, fine.image.height], [plain.image.width * 2, plain.image.height * 2]);
    assert.ok(contrast(plain.image) < 25 && contrast(fine.image) > 60, `contrast ${contrast(plain.image).toFixed(0)} and ${contrast(fine.image).toFixed(0)}`);
    assert.ok(most.image.width <= Math.ceil(plain.image.width * plan.scale), 'never finer than it was drawn');
  },
  emptyResultIsNull() {
    const plan = planWeaponCanvas('w', solidImage(120, 40, [90, 90, 90, 255]), '#22cc44');
    assert.equal(extractWeapon(plan, solidImage(plan.width, plan.height, [0x22, 0xcc, 0x44, 255])), null);
  },
  edgeTouchingWeaponIsFlagged() {
    const plan = planWeaponCanvas('w', solidImage(120, 40, [90, 90, 90, 255]), '#22cc44');
    const [slot] = plan.slots;
    const left = -slot.x / slot.width - 0.1; // reaches past the canvas's left edge
    const { canvas } = drawPolygon(plan, [[left, 0.3], [0.7, 0.3], [0.7, 0.7], [left, 0.7]]);
    assert.equal(extractWeapon(plan, canvas).touchesEdge, true);
    const { canvas: inside } = drawPolygon(plan, [[0.1, 0.3], [0.7, 0.3], [0.7, 0.7], [0.1, 0.7]]);
    assert.equal(extractWeapon(plan, inside).touchesEdge, false);
  },
  fakeWeaponIsLonger() {
    const template = byId('6028吕布');
    const name = RESKIN_PRESETS['6028吕布'].weapon.target.regionName;
    const original = loadDistTemplate('6028吕布').loadOriginals().get(name);
    const plan = planWeaponCanvas(name, original, '#22cc44');
    const extracted = extractWeapon(plan, fakeRepaintWeapon(plan, original));
    assert.ok(extracted, 'fake weapon extracted');
    const longBefore = Math.max(original.width, original.height), longAfter = Math.max(extracted.placement.width, extracted.placement.height);
    assert.ok(longAfter >= longBefore * 1.25, `long side ${longBefore} → ${longAfter}`);
    assert.ok(template, 'template');
  },
  fakeWeaponRunPlaysAllAnimations() {
    for (const id of ['6014蔡文姬', '6028吕布']) {
      const { output, target } = fakeWeaponOutput(id);
      const before = pixiSkeleton(skelBytes(byId(id))), after = pixiSkeleton(output.skeleton);
      let shown = 0;
      forEachSample(before, after, (time, animation) => {
        for (const use of target.uses) {
          const a = before.slots[use.slot].attachment, b = after.slots[use.slot].attachment;
          if (a?.name !== use.attachment) continue;
          shown += 1;
          assert.ok(b instanceof spine.RegionAttachment && b.name === use.attachment, `${id} ${animation} @${time}: weapon shown as a fixed image`);
        }
      });
      assert.ok(shown > 0, `${id}: weapon seen in some frames`);
    }
  },
  weaponStaysInHand() {
    for (const id of ['6014蔡文姬', '6028吕布']) {
      const { output, target } = fakeWeaponOutput(id);
      const after = pixiSkeleton(output.skeleton);
      forEachSample(after, after, (time, animation) => {
        for (const use of target.uses) {
          const slot = after.slots[use.slot], attachment = slot.attachment;
          if (attachment?.name !== use.attachment) continue;
          const corners = regionWorldCorners(slot.bone.matrix, attachment);
          const longest = Math.max(...corners.map((c, i) => Math.hypot(c[0] - corners[(i + 1) % 4][0], c[1] - corners[(i + 1) % 4][1])));
          const grip = [slot.bone.matrix.tx, slot.bone.matrix.ty];
          assert.ok(distanceToQuad(grip, corners) <= longest, `${id} ${animation} @${time}: weapon ${distanceToQuad(grip, corners).toFixed(1)} from its bone (long side ${longest.toFixed(1)})`);
        }
      });
    }
  },
  attachmentSwitchesStillShowWeapon() {
    const { output, target } = fakeWeaponOutput('217双刀兵');
    const before = pixiSkeleton(skelBytes(byId('217双刀兵'))), after = pixiSkeleton(output.skeleton);
    let checked = 0;
    forEachSample(before, after, (time, animation) => {
      for (const use of target.uses) {
        const a = before.slots[use.slot].attachment, b = after.slots[use.slot].attachment;
        assert.equal(b?.name ?? null, a?.name ?? null, `${animation} @${time} slot ${use.slot}`);
        if (a) checked += 1;
      }
    }, 12);
    assert.ok(checked > 0, 'weapon slots shown at some samples');
  },
  twoPagesWhenWeaponIsHuge() {
    const template = byId('6014蔡文姬');
    const target = RESKIN_PRESETS['6014蔡文姬'].weapon.target;
    const region = regionOf(template, target.regionName);
    const output = buildShapedOutput({
      skelBytes: skelBytes(template), atlasText: atlasTextOf(template), pagesPma: [loadDistTemplate('6014蔡文姬').loadPagePma()],
      weapon: { target, original: { width: region.originalWidth, height: region.originalHeight }, image: solidImage(1900, 1900, [10, 200, 10, 255]), placement: { width: 1900, height: 1900, offsetX: -800, offsetY: -800 } },
    });
    assert.equal(output.pagesPma.length, 2);
    assert.deepEqual(output.pagesPma.map((page) => page.name), ['attendant_6014.png', 'attendant_6014_2.png']);
    assert.equal(parseAtlasText(output.atlasText).pages.length, 2);
    const loaded = pixiAtlasNames(output.atlasText);
    assert.deepEqual(loaded.pages, ['attendant_6014.png', 'attendant_6014_2.png'], 'pixi-spine reads both pages');
    assert.ok(loaded.regions.includes('dizi'), 'pixi-spine finds the weapon region');
    assert.ok(pixiSkeleton(output.skeleton), 'skeleton loads');
  },
});
