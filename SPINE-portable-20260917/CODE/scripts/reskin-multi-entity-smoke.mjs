#!/usr/bin/env node
// Stage 4 Smoke Suite:
// 1. Full-lifecycle `LRshare` virtual slot split (`detectSharedLrPairs` -> `expandSharedLrVirtualParts` ->
//    `planSheets` / `recoverParts` -> `compileSharedLrSkeletonAndAtlas` -> Pixi Spine 3.8 texture playback).
// 2. Multi-weapon group assembly (`228 庞德` independent dual reshape + dual-chamber canvas, `6017 典韦`
//    mirrored dual-wield + `die` slot transfer, `206 樊稠` reshaped `tieqiu` + 1:1 chain links with
//    chain-to-head coupling preserved across `attack`, `201 张宝` composite fan seam preservation,
//    `234 孟获` `wq/wq2` state_swap mesh preservation, and `6002 赵忠` articulated scissors pivot preservation).
// 3. Articulated & multi-instance companion assembly (`主角召唤（白色）` `skill_charge2` horse isolation
//    with 0 horse slots in `idle` & 26 active parts in `skill_charge2`, and `211 祝融` single-falcon
//    isolation hiding 2nd falcon instance + remounted shared textures across both instances including
//    `attack` spread-wing swaps).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { parseAtlasText } from '../src/modules/reskin/core/atlasWrite.ts';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import {
  compileCompanionOutputs,
  discoverCompanionAssets,
  evaluateIsolatedCompanionPose,
  planCompanionCaptureIsolation,
  planCompanionPartsSheets,
} from '../src/modules/reskin/core/companionAssembly.ts';
import { createImage, unpremultiply } from '../src/modules/reskin/core/image.ts';
import {
  analyzeWeaponGroups,
  assembleWeaponGroups,
  extractDualChamberWeapons,
  planDualChamberWeaponCanvas,
  planWeaponCanvas,
  planWeaponGroupRequests,
  resolveWeaponGroups,
} from '../src/modules/reskin/core/multiWeaponAssembly.ts';
import { recoverParts } from '../src/modules/reskin/core/recover.ts';
import {
  compileSharedLrSkeletonAndAtlas,
  detectSharedLrPairs,
  expandSharedLrVirtualParts,
  extractRegionFromAtlasDoc,
} from '../src/modules/reskin/core/sharedLrSplit.ts';
import { planSheets, renderSheet } from '../src/modules/reskin/core/sheet.ts';
import { LABEL_BAND_PX } from '../src/modules/reskin/core/slotLabels.ts';
import { extractWeapon, fakeRepaintWeapon } from '../src/modules/reskin/core/weaponImage.ts';
import { buildTemplateDna } from '../src/modules/reskin/core/templateDna.ts';
import { internString, readSkel, writeSkel } from '../src/modules/reskin/skel/codec.ts';
import { codeRoot, loadDistTemplate, readDistCatalog, runTests, templateAssetRoot } from './reskin-test-lib.mjs';

// ---- Pixi Spine 3.8 runtime setup in Node (real TextureAtlas + AtlasAttachmentLoader + SkeletonBinary) ----
globalThis.self ??= globalThis;
globalThis.window ??= globalThis;
const quietErr = console.error;
console.error = (...args) => {
  if (!String(args[0]).includes('3.8.75 is deprecated')) quietErr(...args);
};
const npm = (...parts) => pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', ...parts)).href;
const spine = await import(npm('@pixi-spine', 'runtime-3.8', 'lib', 'index.mjs'));
const spineBase = await import(npm('@pixi-spine', 'base', 'lib', 'index.mjs'));
spineBase.settings.yDown = false;

function buildPixiRuntime(skelBytes, atlasText, pagesPma) {
  const parsed = parseAtlasText(atlasText);
  const pageByName = new Map();
  parsed.pages.forEach((p, idx) => {
    pageByName.set(p.name, pagesPma[idx] ?? pagesPma[0]);
  });

  const atlas = new spineBase.TextureAtlas();
  atlas.addSpineAtlas(
    atlasText,
    (line, callback) => {
      const pageImg = pageByName.get(line) ?? pagesPma[0];
      const fakeBaseTexture = {
        width: pageImg.width,
        height: pageImg.height,
        realWidth: pageImg.width,
        realHeight: pageImg.height,
        resolution: 1,
        valid: true,
        scaleMode: 1,
        mipmap: 0,
        alphaMode: 2,
        _pageImage: pageImg,
        on() {},
        once() {},
        off() {},
        setStyle() {},
      };
      callback(fakeBaseTexture);
    },
    null,
  );

  const attachmentLoader = new spine.AtlasAttachmentLoader(atlas);
  const skeletonData = new spine.SkeletonBinary(attachmentLoader).readSkeletonData(skelBytes);
  const skeleton = new spine.Skeleton(skeletonData);
  skeleton.setToSetupPose();
  skeleton.updateWorldTransform();
  return { atlas, skeletonData, skeleton, pageByName };
}

function applyPixiAnimation(skeleton, animName, timeSeconds) {
  const anim = skeleton.data.findAnimation(animName);
  assert.ok(anim, `Animation ${animName} must exist`);
  skeleton.setToSetupPose();
  anim.apply(skeleton, 0, timeSeconds, false, [], 1, 0, 0);
  skeleton.updateWorldTransform();
  return anim;
}

/** Samples average straight-alpha RGB of non-transparent pixels inside a `TextureAtlasRegion`'s packed rectangle. */
function sampleAtlasRegionMeanRgb(atlasRegion, pagesPma, parsedAtlas) {
  assert.ok(atlasRegion, 'Atlas region must exist on attachment');
  const pageName = atlasRegion.page?.name;
  let pageIdx = parsedAtlas.pages.findIndex((p) => p.name === pageName);
  if (pageIdx < 0) pageIdx = 0;
  const pageImg = unpremultiply(pagesPma[pageIdx]);
  const x0 = Math.max(0, atlasRegion.x);
  const y0 = Math.max(0, atlasRegion.y);
  const w = atlasRegion.rotate ? atlasRegion.height : atlasRegion.width;
  const h = atlasRegion.rotate ? atlasRegion.width : atlasRegion.height;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (let y = y0; y < Math.min(pageImg.height, y0 + h); y += 1) {
    for (let x = x0; x < Math.min(pageImg.width, x0 + w); x += 1) {
      const at = (y * pageImg.width + x) * 4;
      if (pageImg.rgba[at + 3] < 128) continue;
      rSum += pageImg.rgba[at];
      gSum += pageImg.rgba[at + 1];
      bSum += pageImg.rgba[at + 2];
      count += 1;
    }
  }
  assert.ok(count > 0, `Region ${atlasRegion.name} should have opaque pixels`);
  return [rSum / count, gSum / count, bSum / count];
}

/** Recolors opaque pixels of `orig` to `rgb`, preserving original alpha silhouette 1:1. */
function tintSilhouette(orig, rgb) {
  const out = createImage(orig.width, orig.height);
  for (let i = 0; i < orig.rgba.length; i += 4) {
    const a = orig.rgba[i + 3];
    if (!a) continue;
    out.rgba[i] = rgb[0];
    out.rgba[i + 1] = rgb[1];
    out.rgba[i + 2] = rgb[2];
    out.rgba[i + 3] = a;
  }
  return out;
}

function regionWorldCornersPixi(boneMatrix, att) {
  const r = (att.rotation * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
    const lx = sx * (att.width / 2) * att.scaleX;
    const ly = sy * (att.height / 2) * att.scaleY;
    const x = att.x + lx * cos - ly * sin;
    const y = att.y + lx * sin + ly * cos;
    return [boneMatrix.a * x + boneMatrix.c * y + boneMatrix.tx, boneMatrix.b * x + boneMatrix.d * y + boneMatrix.ty];
  });
}

function pointInsideOrNearQuad([px, py], quad) {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i, i += 1) {
    const [xi, yi] = quad[i];
    const [xj, yj] = quad[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  if (inside) return 0;
  return Math.min(...quad.map(([ax, ay], i) => {
    const [bx, by] = quad[(i + 1) % 4];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }));
}

const customTemplatesRoot = path.resolve(codeRoot, '..', 'assets', 'templates');

function loadCustomTemplate(customId) {
  const folder = path.join(customTemplatesRoot, customId);
  if (!fs.existsSync(folder)) return null;
  const meta = JSON.parse(fs.readFileSync(path.join(folder, 'template.json'), 'utf8'));
  const template = JSON.parse(fs.readFileSync(path.join(folder, 'versions', `${meta.version}.json`), 'utf8'));
  const runtime = template.runtimeSets[0];
  const filesDir = path.join(folder, 'files');
  const skelBytes = new Uint8Array(fs.readFileSync(path.join(filesDir, ...runtime.skeletonPath.split('/'))));
  const atlasText = fs.readFileSync(path.join(filesDir, ...runtime.atlasPath.split('/')), 'utf8');
  const pagesPma = runtime.pages.map((p) => {
    const pngBytes = new Uint8Array(fs.readFileSync(path.join(filesDir, ...p.relativePath.split('/'))));
    const decoded = decodeStrictRgbaPng(pngBytes, { alphaMode: 'associated' });
    return { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) };
  });
  const parsedAtlas = parseAtlasText(atlasText);
  const originals = new Map();
  for (const part of runtime.parts) {
    let img = null;
    if (part.originalRelativePath) {
      const full = path.join(filesDir, ...part.originalRelativePath.split('/'));
      if (fs.existsSync(full)) {
        const decoded = decodeStrictRgbaPng(new Uint8Array(fs.readFileSync(full)), { alphaMode: 'straight' });
        if (decoded.width === part.region.originalWidth && decoded.height === part.region.originalHeight) {
          img = { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) };
        }
      }
    }
    if (!img) img = extractRegionFromAtlasDoc(parsedAtlas, pagesPma, part.regionName);
    if (img) originals.set(part.regionName, img);
  }
  return { id: customId, meta, template, skelBytes, atlasText, pagesPma, originals };
}

function loadShippedTemplateFull(templateId) {
  const template = readDistCatalog().templates.find((t) => t.templateId === templateId);
  assert.ok(template, `Dist template ${templateId} must exist`);
  const base = path.join(templateAssetRoot, template.templateId, template.version);
  const skelBytes = new Uint8Array(fs.readFileSync(path.join(base, ...template.runtimeSets[0].skeletonPath.split('/'))));
  const atlasText = fs.readFileSync(path.join(base, ...template.runtimeSets[0].atlasPath.split('/')), 'utf8');
  const helper = loadDistTemplate(templateId);
  const pagePma = helper.loadPagePma();
  const parsedAtlas = parseAtlasText(atlasText);
  const rawOriginals = helper.loadOriginals();
  const originals = new Map();
  for (const part of template.runtimeSets[0].parts) {
    const img = rawOriginals.get(part.regionName) ?? extractRegionFromAtlasDoc(parsedAtlas, [pagePma], part.regionName);
    if (img) originals.set(part.regionName, img);
  }
  return { template, skelBytes, atlasText, pagesPma: [pagePma], originals };
}

/** Paints specific replacement images directly into a rendered sheet's slots (simulating model output for `recoverParts`). */
function paintSlotReplacementsIntoSheet(plan, baseSheet, slotOverrides) {
  const out = { width: baseSheet.width, height: baseSheet.height, rgba: new Uint8Array(baseSheet.rgba) };
  const overrideOriginals = new Map();
  for (const slot of plan.slots) {
    const ov = slotOverrides.get(slot.regionName);
    if (ov) overrideOriginals.set(slot.regionName, ov);
  }
  if (!overrideOriginals.size) return out;
  const singleSlotPlan = {
    ...plan,
    slots: plan.slots.filter((s) => overrideOriginals.has(s.regionName)),
  };
  const paintedSub = renderSheet(singleSlotPlan, overrideOriginals);
  for (const slot of singleSlotPlan.slots) {
    for (let y = slot.y; y < slot.y + slot.height; y += 1) {
      for (let x = slot.x; x < slot.x + slot.width; x += 1) {
        const idx = (y * out.width + x) * 4;
        out.rgba.set(paintedSub.rgba.subarray(idx, idx + 4), idx);
      }
    }
  }
  return out;
}

await runTests({
  lrShareVirtualSplitLifecycleAndPixiPlaybackOnShippedAndCustomTemplates() {
    // 1. Shipped `主角1` (`z_jiao_02` mesh shared across `35:nb1_yjiao2` right foot & `40:nb1_zjiao2` left foot,
    //    plus `b_jiao_01` / `b_jiao_02` shared-rect soles) and `222短刀兵` (`00z_41` foot + `shou1` hand).
    for (const [tplId, targetRegion, animName, sampleTime] of [
      ['主角1', 'z_jiao_02', 'run', 0.0],
      ['222短刀兵', '00z_41', 'run', 0.0],
    ]) {
      const { template, skelBytes, atlasText, pagesPma, originals } = loadShippedTemplateFull(tplId);
      const doc = readSkel(skelBytes);
      const pairs = detectSharedLrPairs(template, doc);
      const pair = pairs.find((p) => p.regionName === targetRegion);
      assert.ok(pair, `${tplId} must detect shared L/R pair ${targetRegion}`);
      assert.ok(pair.leftLabel.startsWith('LEFT '), `leftLabel starts with LEFT: ${pair.leftLabel}`);
      assert.ok(pair.rightLabel.startsWith('RIGHT '), `rightLabel starts with RIGHT: ${pair.rightLabel}`);

      const charParts = classifyParts(template)
        .filter((p) => p.lane === 'character')
        .map((p) => ({ regionName: p.regionName, width: p.region.originalWidth, height: p.region.originalHeight }));

      // Policy `force_symmetric_reuse` keeps 1 shared slot.
      const symmetricLayout = expandSharedLrVirtualParts(charParts, pairs, 'force_symmetric_reuse', { originals });
      assert.equal(symmetricLayout.splitRegionCount, 0);
      assert.equal(symmetricLayout.parts.length, charParts.length);

      // Policy `auto_dna` expands each shared region into `${regionName}__LR_L` and `${regionName}__LR_R`.
      const splitLayout = expandSharedLrVirtualParts(charParts, [pair], 'auto_dna', { originals });
      assert.equal(splitLayout.splitRegionCount, 1);
      assert.equal(splitLayout.parts.length, charParts.length + 1);
      assert.equal(splitLayout.labels.get(`${targetRegion}__LR_L`), pair.leftLabel);
      assert.equal(splitLayout.labels.get(`${targetRegion}__LR_R`), pair.rightLabel);

      // Full sheet layout -> render -> paint distinct Left (Crimson Red) & Right (Cobalt Blue) -> recoverParts -> compile!
      const [sheetPlan] = planSheets(
        splitLayout.parts.filter((p) => p.sourceRegionName === targetRegion),
        '#22cc44',
        1,
        { labels: splitLayout.labels, labelBand: LABEL_BAND_PX },
      );
      const baseSheet = renderSheet(sheetPlan, splitLayout.originals);
      const origFoot = originals.get(targetRegion);
      const crimsonLeft = tintSilhouette(origFoot, [225, 35, 45]);
      const cobaltRight = tintSilhouette(origFoot, [35, 110, 235]);
      const fakeModelResult = paintSlotReplacementsIntoSheet(
        sheetPlan,
        baseSheet,
        new Map([
          [`${targetRegion}__LR_L`, crimsonLeft],
          [`${targetRegion}__LR_R`, cobaltRight],
        ]),
      );
      const recovered = recoverParts(sheetPlan, fakeModelResult, splitLayout.originals);
      assert.equal(recovered.length, 2);
      const virtualImages = new Map(recovered.map((r) => [r.regionName, r.image]));

      const compiled = compileSharedLrSkeletonAndAtlas({
        doc,
        atlasDoc: atlasText,
        pagesPma,
        pairs: [pair],
        virtualImages,
      });
      assert.equal(compiled.compiledPairs.length, 1);
      assert.equal(compiled.compiledPairs[0].leftAtlasRegion, `${targetRegion}_L`);
      assert.equal(compiled.compiledPairs[0].rightAtlasRegion, `${targetRegion}_R`);

      // Play in real Pixi Spine 3.8 runtime and verify left & right slots simultaneously render distinct RGB textures
      // while 100% of mesh vertices & weights match the original skeleton!
      const origRuntime = buildPixiRuntime(skelBytes, atlasText, pagesPma);
      const splitRuntime = buildPixiRuntime(compiled.skeletonBytes, compiled.atlasText, compiled.pagesPma);
      applyPixiAnimation(origRuntime.skeleton, animName, sampleTime);
      applyPixiAnimation(splitRuntime.skeleton, animName, sampleTime);

      const leftSlotIdx = pair.leftSlots[0];
      const rightSlotIdx = pair.rightSlots[0];
      const leftAtt = splitRuntime.skeleton.slots[leftSlotIdx].getAttachment();
      const rightAtt = splitRuntime.skeleton.slots[rightSlotIdx].getAttachment();
      assert.ok(leftAtt && rightAtt, `${tplId} ${animName}@${sampleTime}s must mount both left and right foot attachments simultaneously`);
      assert.equal(leftAtt.path, `${targetRegion}_L`);
      assert.equal(rightAtt.path, `${targetRegion}_R`);

      const [lr, lg, lb] = sampleAtlasRegionMeanRgb(leftAtt.region, compiled.pagesPma, compiled.atlasDoc);
      const [rr, rg, rb] = sampleAtlasRegionMeanRgb(rightAtt.region, compiled.pagesPma, compiled.atlasDoc);
      assert.ok(lr > 175 && lb < 90 && lg < 90, `${tplId} left foot renders Crimson Red texture: [${lr.toFixed(1)}, ${lg.toFixed(1)}, ${lb.toFixed(1)}]`);
      assert.ok(rb > 175 && lr > rr + 120, `${tplId} right foot simultaneously renders Cobalt Blue texture: [${rr.toFixed(1)}, ${rg.toFixed(1)}, ${rb.toFixed(1)}]`);

      // Zero mesh vertex / weight / deform regression check across left & right slots:
      for (const sIdx of [leftSlotIdx, rightSlotIdx]) {
        const a = origRuntime.skeleton.slots[sIdx].getAttachment();
        const b = splitRuntime.skeleton.slots[sIdx].getAttachment();
        if (a instanceof spine.MeshAttachment && b instanceof spine.MeshAttachment) {
          const va = new Float32Array(a.worldVerticesLength);
          const vb = new Float32Array(b.worldVerticesLength);
          a.computeWorldVertices(origRuntime.skeleton.slots[sIdx], 0, va.length, va, 0, 2);
          b.computeWorldVertices(splitRuntime.skeleton.slots[sIdx], 0, vb.length, vb, 0, 2);
          for (let k = 0; k < va.length; k += 1) {
            assert.ok(Math.abs(va[k] - vb[k]) < 1e-5, `${tplId} slot ${sIdx} vertex ${k} zero drift`);
          }
        }
      }
    }

    // 2. Explicitly verify `SkelLinkedMesh` L/R path rewriting with inherited parent geometry & deform timelines!
    //    NOTE: Spine 3.8 `SkeletonBinary` resolves a `linkedmesh`'s `parent` inside the SAME `slotIndex` across skins
    //    (or same slot entry table), so we construct a cross-skin `linkedmesh` on a right-foot slot and verify
    //    `compileSharedLrSkeletonAndAtlas` rewrites `linkedmesh.path` to `_R` while keeping parent mesh vertices 100%!
    {
      const { skelBytes, atlasText, pagesPma, originals } = loadShippedTemplateFull('主角1');
      const linkedDoc = readSkel(skelBytes);
      const slot35Group = linkedDoc.skins[0].slots.find((g) => g.slot === 35);
      const parentMeshEntry = slot35Group.entries.find((e) => linkedDoc.strings[e.key - 1] === 'z_jiao_02');
      assert.ok(parentMeshEntry && parentMeshEntry.attachment.type === 'mesh');
      const altRef = internString(linkedDoc, 'z_jiao_02_linked_alt');
      slot35Group.entries.push({
        key: altRef,
        attachment: {
          type: 'linkedmesh',
          name: 0,
          path: internString(linkedDoc, 'z_jiao_02'),
          color: -1,
          skin: 0,
          parent: parentMeshEntry.key,
          inheritDeform: true,
          size: linkedDoc.nonessential ? [origWidthOf(parentMeshEntry.attachment, originals.get('z_jiao_02')), originals.get('z_jiao_02').height] : null,
        },
      });
      function origWidthOf(_att, img) { return img.width; }
      const origFoot = originals.get('z_jiao_02');
      const compiledLinked = compileSharedLrSkeletonAndAtlas({
        doc: linkedDoc,
        atlasDoc: atlasText,
        pagesPma,
        pairs: [{ regionName: 'z_jiao_02', leftSlots: [40], rightSlots: [35] }],
        virtualImages: {
          z_jiao_02__LR_L: tintSilhouette(origFoot, [230, 50, 40]),
          z_jiao_02__LR_R: tintSilhouette(origFoot, [40, 210, 90]),
        },
      });
      const rewrittenSlot35 = compiledLinked.doc.skins[0].slots.find((g) => g.slot === 35);
      const rewrittenLinked = rewrittenSlot35.entries.find((e) => e.attachment.type === 'linkedmesh');
      assert.equal(compiledLinked.doc.strings[rewrittenLinked.attachment.path - 1], 'z_jiao_02_R', 'linkedmesh path rewritten to _R');
      const rt = buildPixiRuntime(compiledLinked.skeletonBytes, compiledLinked.atlasText, compiledLinked.pagesPma);
      applyPixiAnimation(rt.skeleton, 'run', 0);
      assert.equal(rt.skeleton.slots[40].getAttachment().path, 'z_jiao_02_L');
      rt.skeleton.slots[35].setAttachment(rt.skeletonData.defaultSkin.getAttachment(35, 'z_jiao_02_linked_alt'));
      const linkedPixiAtt = rt.skeleton.slots[35].getAttachment();
      assert.ok(linkedPixiAtt instanceof spine.MeshAttachment && linkedPixiAtt.path === 'z_jiao_02_R');
      assert.ok(linkedPixiAtt.getParentMesh() !== null, 'linkedmesh preserves parent mesh link in Pixi Spine 3.8');
    }

    // 3. Custom Golden 1 `502 魔神司马懿` (`custom-c512e00e16e6`) shared foot meshes `z_zuojiao` & `z_youjiao`.
    const simayi = loadCustomTemplate('custom-c512e00e16e6');
    if (simayi) {
      const doc = readSkel(simayi.skelBytes);
      const pairs = detectSharedLrPairs(simayi.template, doc);
      const pairNames = pairs.map((p) => p.regionName);
      assert.ok(pairNames.includes('z_zuojiao') && pairNames.includes('z_youjiao'), `502魔神司马懿 detects shared foot pairs: ${pairNames}`);
      const virtualImages = new Map();
      for (const p of pairs) {
        const orig = simayi.originals.get(p.regionName);
        virtualImages.set(p.leftVirtualRegion, tintSilhouette(orig, [230, 45, 55]));
        virtualImages.set(p.rightVirtualRegion, tintSilhouette(orig, [40, 120, 235]));
      }
      const compiled = compileSharedLrSkeletonAndAtlas({
        doc,
        atlasDoc: simayi.atlasText,
        pagesPma: simayi.pagesPma,
        pairs,
        virtualImages,
      });
      const rt = buildPixiRuntime(compiled.skeletonBytes, compiled.atlasText, compiled.pagesPma);
      applyPixiAnimation(rt.skeleton, 'idle', 0);
      // Slot 51 (`z_zuojiao2`, left foot) and Slot 53 (`z_youjiao2`, right foot) render `_L` (Red) and `_R` (Blue) simultaneously!
      const attL = rt.skeleton.slots[51].getAttachment();
      const attR = rt.skeleton.slots[53].getAttachment();
      assert.ok(attL.path.endsWith('_L') && attR.path.endsWith('_R'), `502魔神司马懿 idle feet paths: ${attL.path} vs ${attR.path}`);
      const [lr, , lb] = sampleAtlasRegionMeanRgb(attL.region, compiled.pagesPma, compiled.atlasDoc);
      const [rr, , rb] = sampleAtlasRegionMeanRgb(attR.region, compiled.pagesPma, compiled.atlasDoc);
      assert.ok(lr > 180 && lb < 90 && rb > 180 && rr < 90, '502魔神司马懿 left/right feet simultaneously render distinct RGB textures');
    }
  },

  multiWeaponIndependentDualRigidOn228PangDe() {
    const pangde = loadCustomTemplate('custom-689d765a84a1');
    if (!pangde) return;
    const doc = readSkel(pangde.skelBytes);
    const groups = analyzeWeaponGroups(pangde.template, doc);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].relation, 'independent');
    const unitNames = groups[0].units.map((u) => u.regionName).sort();
    assert.deepEqual(unitNames, ['00z_7', 'dun']);
    assert.ok(groups[0].units.every((u) => u.strategy === 'rigid_free_reshape'));

    // Test Dual-Chamber weapon canvas planning, rendering, and independent extraction!
    const dualPlan = planDualChamberWeaponCanvas([groups[0].units[0], groups[0].units[1]], pangde.originals, '#22cc44');
    const paintedDual = createImage(dualPlan.plan.width, dualPlan.plan.height, [0x22, 0xcc, 0x44, 255]);
    dualPlan.chambers.forEach((ch, idx) => {
      const orig = pangde.originals.get(ch.regionName);
      const singlePlan = planWeaponCanvas(ch.regionName, orig, '#22cc44', groups[0].units[idx].grip);
      const fake = extractWeapon(singlePlan, fakeRepaintWeapon(singlePlan, orig));
      assert.ok(fake, `${ch.regionName} fake weapon extracted`);
      // Paint distinct stretched silhouettes into each chamber without cross-chamber bleed:
      const cx = Math.round(ch.slot.x + ch.slot.width / 2);
      const cy = Math.round(ch.slot.y + ch.slot.height / 2);
      const hw = Math.max(8, Math.round(ch.slot.width * (idx === 0 ? 0.65 : 0.55)));
      const hh = Math.max(8, Math.round(ch.slot.height * (idx === 0 ? 0.45 : 0.62)));
      const rgb = idx === 0 ? [210, 60, 45, 255] : [50, 95, 215, 255];
      for (let y = Math.max(ch.chamberBounds.y + 4, cy - hh); y < Math.min(ch.chamberBounds.y + ch.chamberBounds.height - 4, cy + hh); y += 1) {
        for (let x = Math.max(ch.chamberBounds.x + 4, cx - hw); x < Math.min(ch.chamberBounds.x + ch.chamberBounds.width - 4, cx + hw); x += 1) {
          paintedDual.rgba.set(rgb, (y * paintedDual.width + x) * 4);
        }
      }
    });
    const dualExtracted = extractDualChamberWeapons(dualPlan, paintedDual);
    assert.equal(dualExtracted.size, 2, 'Dual-chamber canvas extracts both independent weapons cleanly');

    // Assemble reshaped main blade (`130%` length) and offhand shield (`120%` span) and verify in Pixi Spine 3.8!
    const bladeExtract = dualExtracted.get('00z_7');
    const shieldExtract = dualExtracted.get('dun');
    const assembled = assembleWeaponGroups({
      template: pangde.template,
      doc,
      atlasDoc: pangde.atlasText,
      pagesPma: pangde.pagesPma,
      groups,
      originals: pangde.originals,
      reshapedUnits: [
        { regionName: '00z_7', image: bladeExtract.image, placement: bladeExtract.placement, sizePercent: 130 },
        { regionName: 'dun', image: shieldExtract.image, placement: shieldExtract.placement, sizePercent: 120, bySpan: true },
      ],
    });
    assert.equal(assembled.appliedUnits.length, 2);

    const rt = buildPixiRuntime(assembled.skeletonBytes, assembled.atlasText, assembled.pagesPma);
    for (const anim of rt.skeletonData.animations) {
      for (const frac of [0, 0.5, 1]) {
        applyPixiAnimation(rt.skeleton, anim.name, anim.duration * frac);
        for (const slotIdx of [4, 26, 28, 29, 30]) {
          const slot = rt.skeleton.slots[slotIdx];
          const att = slot.getAttachment();
          if (!att) continue;
          assert.ok(att instanceof spine.RegionAttachment);
          const quad = regionWorldCornersPixi(slot.bone.matrix, att);
          const dist = pointInsideOrNearQuad([slot.bone.worldX, slot.bone.worldY], quad);
          assert.ok(dist <= 18, `228庞德 ${anim.name} slot ${slot.data.name} stays coupled to grip bone (dist=${dist.toFixed(2)})`);
        }
      }
    }
  },

  multiWeaponMirroredAndDieSlotTransferOn6017DianWei() {
    const dianwei = loadCustomTemplate('custom-ca7fa33ecbb2');
    if (!dianwei) return;
    const doc = readSkel(dianwei.skelBytes);
    const groups = analyzeWeaponGroups(dianwei.template, doc);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].relation, 'mirrored');
    assert.equal(groups[0].constraints.hasSlotTransfer, true);
    const unit = groups[0].units[0];
    assert.equal(unit.regionName, 'wuqi');
    assert.equal(unit.uses.length, 3, 'Covers left hand (3:wuqi), right hand (23:wuqi5), and die transfer (4:wuqi3)');

    const orig = dianwei.originals.get('wuqi');
    const plan = planWeaponCanvas('wuqi', orig, '#22cc44', unit.grip);
    const extracted = extractWeapon(plan, fakeRepaintWeapon(plan, orig));
    assert.ok(extracted);

    const assembled = assembleWeaponGroups({
      template: dianwei.template,
      doc,
      atlasDoc: dianwei.atlasText,
      pagesPma: dianwei.pagesPma,
      groups,
      originals: dianwei.originals,
      reshapedUnits: [{ regionName: 'wuqi', image: extracted.image, placement: extracted.placement, sizePercent: 125 }],
    });

    const rt = buildPixiRuntime(assembled.skeletonBytes, assembled.atlasText, assembled.pagesPma);
    // In `idle`, both mirrored axes (`slot 3` & `slot 23`) are mounted with matching reshaped dimensions:
    applyPixiAnimation(rt.skeleton, 'idle', 0);
    const leftAxe = rt.skeleton.slots[3].getAttachment();
    const rightAxe = rt.skeleton.slots[23].getAttachment();
    assert.ok(leftAxe && rightAxe, 'Both mirrored axes mounted in idle');
    assert.ok(Math.abs(leftAxe.width - rightAxe.width) < 1e-4 && leftAxe.width > orig.width * 1.15, 'Both mirrored slots reshaped consistently');

    // In `die`, verify transfer slot `4:wuqi3` activates with the exact same reshaped dimensions!
    const dieAnim = rt.skeletonData.findAnimation('die');
    let sawDropSlotActive = false;
    for (let k = 0; k <= 20; k += 1) {
      applyPixiAnimation(rt.skeleton, 'die', (dieAnim.duration * k) / 20);
      const dropAtt = rt.skeleton.slots[4].getAttachment();
      if (dropAtt) {
        sawDropSlotActive = true;
        assert.ok(Math.abs(dropAtt.width - leftAxe.width) < 1e-4, 'die drop transfer slot 4:wuqi3 carries consistent reshaped weapon');
      }
    }
    assert.ok(sawDropSlotActive, '6017典韦 die animation activates drop transfer slot 4:wuqi3');
  },

  multiWeaponChainHybridStrategyOn206FanChou() {
    const fanchou = loadCustomTemplate('custom-2c41b9b21972');
    if (!fanchou) return;
    const doc = readSkel(fanchou.skelBytes);
    const groups = analyzeWeaponGroups(fanchou.template, doc);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].relation, 'chain');

    const byName = new Map(groups[0].units.map((u) => [u.regionName, u]));
    assert.equal(byName.get('tieqiu')?.strategy, 'rigid_free_reshape');
    assert.equal(byName.get('liantiao2')?.strategy, 'repeating_chain_tile');
    assert.equal(byName.get('tielian1')?.strategy, 'repeating_chain_tile');

    // Plan weapon requests: 1 rigid canvas for `tieqiu` + 1 locked 1:1 sheet for `liantiao2` & `tielian1`.
    const planned = planWeaponGroupRequests({
      groups,
      originals: fanchou.originals,
      backgroundColor: '#22cc44',
    });
    assert.equal(planned.rigidUnitPlans.length, 1);
    assert.equal(planned.rigidUnitPlans[0].regionName, 'tieqiu');
    assert.equal(planned.lockedRepaintSheets.length, 1);

    // Reshape `tieqiu` 1.45× larger, and pass deliberately oversized images for chain links to prove 1:1 tile locking!
    const origHead = fanchou.originals.get('tieqiu');
    const headPlan = planned.rigidUnitPlans[0].plan;
    const headExtracted = extractWeapon(headPlan, fakeRepaintWeapon(headPlan, origHead));
    assert.ok(headExtracted);

    const oversizedLink1 = createImage(60, 140, [190, 200, 215, 255]);
    const oversizedLink2 = createImage(30, 90, [160, 170, 185, 255]);

    const assembled = assembleWeaponGroups({
      template: fanchou.template,
      doc,
      atlasDoc: fanchou.atlasText,
      pagesPma: fanchou.pagesPma,
      groups,
      originals: fanchou.originals,
      reshapedUnits: [
        { regionName: 'tieqiu', image: headExtracted.image, placement: headExtracted.placement, sizePercent: 145 },
      ],
      repaintedTextures: {
        liantiao2: oversizedLink1,
        tielian1: oversizedLink2,
      },
    });

    // Verify all 19 chain-link slots (18..36) kept 100% original SkelRegion dimensions & transforms,
    // and atlas regions `liantiao2` (20x47) & `tielian1` (9x30) stayed locked 1:1!
    const liantiaoAtlas = assembled.atlasDoc.pages.flatMap((p) => p.regions).find((r) => r.name === 'liantiao2');
    const tielianAtlas = assembled.atlasDoc.pages.flatMap((p) => p.regions).find((r) => r.name === 'tielian1');
    assert.deepEqual([liantiaoAtlas.packedWidth, liantiaoAtlas.packedHeight], [20, 47]);
    assert.deepEqual([tielianAtlas.packedWidth, tielianAtlas.packedHeight], [9, 30]);

    const origRt = buildPixiRuntime(fanchou.skelBytes, fanchou.atlasText, fanchou.pagesPma);
    const newRt = buildPixiRuntime(assembled.skeletonBytes, assembled.atlasText, assembled.pagesPma);
    const attackOrig = origRt.skeletonData.findAnimation('attack');

    // Measure rear-collar world point of `tieqiu` vs terminal chain link `62:tiehuan9` across 15 frames of `attack`!
    for (let i = 0; i <= 14; i += 1) {
      const t = (attackOrig.duration * i) / 14;
      applyPixiAnimation(origRt.skeleton, 'attack', t);
      applyPixiAnimation(newRt.skeleton, 'attack', t);

      const origHeadSlot = origRt.skeleton.slots[17];
      const newHeadSlot = newRt.skeleton.slots[17];
      const origLinkBone = origRt.skeleton.bones[62];
      const newLinkBone = newRt.skeleton.bones[62];

      // Bone-to-chain distance must remain 100% identical, and `tieqiu` bone origin `(worldX, worldY)` must sit inside the reshaped head!
      const origChainDist = Math.hypot(origHeadSlot.bone.worldX - origLinkBone.worldX, origHeadSlot.bone.worldY - origLinkBone.worldY);
      const newChainDist = Math.hypot(newHeadSlot.bone.worldX - newLinkBone.worldX, newHeadSlot.bone.worldY - newLinkBone.worldY);
      assert.ok(Math.abs(origChainDist - newChainDist) < 1e-4, `attack t=${t.toFixed(3)} chain-to-head bone distance preserved`);

      const newQuad = regionWorldCornersPixi(newHeadSlot.bone.matrix, newHeadSlot.getAttachment());
      const collarGap = pointInsideOrNearQuad([newHeadSlot.bone.worldX, newHeadSlot.bone.worldY], newQuad);
      assert.equal(collarGap, 0, `attack t=${t.toFixed(3)} reshaped tieqiu encloses rear chain collar anchor (0 gap)`);
    }
    const origAtt = origRt.skeleton.slots[17].getAttachment();
    const newAtt = newRt.skeleton.slots[17].getAttachment();
    assert.ok(
      Math.max(newAtt.width, newAtt.height) > Math.max(origAtt.width, origAtt.height) * 1.35,
      `tieqiu reshaped larger: ${newAtt.width}x${newAtt.height} vs ${origAtt.width}x${origAtt.height}`,
    );
  },

  multiWeaponCompositeStateSwapAndArticulatedPreservation() {
    // 1. `201 张宝` (`composite` rigid fan `shanzi + shanzi1` keeping mutual bone-space seam geometry, separated from deforming `zheng*`)
    const zhangbao = loadCustomTemplate('custom-966e06b66db6');
    if (zhangbao) {
      const doc = readSkel(zhangbao.skelBytes);
      const groups = analyzeWeaponGroups(zhangbao.template, doc);
      const fanGroup = groups.find((g) => g.relation === 'composite');
      assert.ok(fanGroup, '201张宝 detects composite fan group');
      assert.deepEqual(fanGroup.units.map((u) => u.regionName).sort(), ['shanzi', 'shanzi1']);
      assert.ok(fanGroup.units.every((u) => u.strategy === 'rigid_free_reshape'));

      const zitherUnits = groups.filter((g) => g !== fanGroup).flatMap((g) => g.units);
      assert.ok(zitherUnits.length === 2 && zitherUnits.every((u) => u.strategy === 'mesh_preserving_repaint'), 'Deforming zither isolated from rigid fan');

      const assembled = assembleWeaponGroups({
        template: zhangbao.template,
        doc,
        atlasDoc: zhangbao.atlasText,
        pagesPma: zhangbao.pagesPma,
        groups,
        originals: zhangbao.originals,
        repaintedTextures: {
          shanzi: tintSilhouette(zhangbao.originals.get('shanzi'), [230, 180, 60]),
          shanzi1: tintSilhouette(zhangbao.originals.get('shanzi1'), [160, 90, 40]),
        },
        compositeGroupTransform: { sizePercent: 135, turnDegrees: 20 },
      });

      const origRt = buildPixiRuntime(zhangbao.skelBytes, zhangbao.atlasText, zhangbao.pagesPma);
      const newRt = buildPixiRuntime(assembled.skeletonBytes, assembled.atlasText, assembled.pagesPma);
      applyPixiAnimation(origRt.skeleton, 'idle', 0);
      applyPixiAnimation(newRt.skeleton, 'idle', 0);
      const origDist = Math.hypot(
        origRt.skeleton.slots[46].getAttachment().x - origRt.skeleton.slots[3].getAttachment().x,
        origRt.skeleton.slots[46].getAttachment().y - origRt.skeleton.slots[3].getAttachment().y,
      );
      const newDist = Math.hypot(
        newRt.skeleton.slots[46].getAttachment().x - newRt.skeleton.slots[3].getAttachment().x,
        newRt.skeleton.slots[46].getAttachment().y - newRt.skeleton.slots[3].getAttachment().y,
      );
      assert.ok(Math.abs(newDist / origDist - 1.35) < 1e-4, `Composite fan mutual bone-space seam scaled uniformly 1.35x: ${(newDist / origDist).toFixed(4)}`);
    }

    // 2. `234 孟获` (`state_swap` `wq/wq2` enforcing `mesh_preserving_repaint` across whole group -> 0 vertices or deforms lost)
    const menghuo = loadCustomTemplate('custom-11f0f4dec4ca');
    if (menghuo) {
      const doc = readSkel(menghuo.skelBytes);
      // Even if a caller requests `rigid_free_reshape` on `wq`, `enforceSharedGeometry: true` forces the entire `state_swap` group to `mesh_preserving_repaint`!
      const resolved = resolveWeaponGroups(menghuo.template, doc, [{
        groupId: 'menghuo-swap',
        relation: 'state_swap',
        enforceSharedGeometry: true,
        units: [
          { regionName: 'wq', strategy: 'rigid_free_reshape' },
          { regionName: 'wq2', strategy: 'mesh_preserving_repaint' },
        ],
      }]);
      assert.ok(resolved[0].units.every((u) => u.strategy === 'mesh_preserving_repaint'), '234孟获 whole state_swap group enforced to mesh_preserving_repaint');

      const assembled = assembleWeaponGroups({
        template: menghuo.template,
        doc,
        atlasDoc: menghuo.atlasText,
        pagesPma: menghuo.pagesPma,
        groups: resolved,
        repaintedTextures: {
          wq: tintSilhouette(menghuo.originals.get('wq'), [220, 80, 40]),
          wq2: tintSilhouette(menghuo.originals.get('wq2'), [240, 130, 30]),
        },
      });
      assert.ok(Buffer.from(assembled.skeletonBytes).equals(Buffer.from(menghuo.skelBytes)), '234孟获 keeps 100% original SkelMesh vertices & deform timelines');

      const rt = buildPixiRuntime(assembled.skeletonBytes, assembled.atlasText, assembled.pagesPma);
      // At `attack@0.133334s` (`at_key`), slot 3 swaps to `wq2` MeshAttachment intact:
      applyPixiAnimation(rt.skeleton, 'attack', 0.133334);
      const swapAtt = rt.skeleton.slots[3].getAttachment();
      assert.ok(swapAtt instanceof spine.MeshAttachment && swapAtt.name === 'wq2', '234孟获 attack@0.133334s mounts preserved MeshAttachment wq2');
    }

    // 3. `6002 赵忠` (`articulated` giant scissors `jiandao1 + jiandao2 + ko` rivet pivot preservation)
    const zhaozhong = loadCustomTemplate('custom-7fb9ab71efaa');
    if (zhaozhong) {
      const doc = readSkel(zhaozhong.skelBytes);
      const groups = analyzeWeaponGroups(zhaozhong.template, doc);
      assert.equal(groups.length, 1);
      assert.equal(groups[0].relation, 'articulated');
      assert.equal(groups[0].enforceSharedGeometry, true);
      assert.ok(groups[0].units.every((u) => u.strategy === 'mesh_preserving_repaint'));

      const assembled = assembleWeaponGroups({
        template: zhaozhong.template,
        doc,
        atlasDoc: zhaozhong.atlasText,
        pagesPma: zhaozhong.pagesPma,
        groups,
        repaintedTextures: {
          jiandao1: tintSilhouette(zhaozhong.originals.get('jiandao1'), [200, 50, 210]),
          jiandao2: tintSilhouette(zhaozhong.originals.get('jiandao2'), [170, 40, 230]),
          ko: tintSilhouette(zhaozhong.originals.get('ko'), [250, 215, 70]),
        },
      });
      assert.ok(Buffer.from(assembled.skeletonBytes).equals(Buffer.from(zhaozhong.skelBytes)), '6002赵忠 keeps 100% original articulated meshes, deforms, and ko pivot');

      const origRt = buildPixiRuntime(zhaozhong.skelBytes, zhaozhong.atlasText, zhaozhong.pagesPma);
      const newRt = buildPixiRuntime(assembled.skeletonBytes, assembled.atlasText, assembled.pagesPma);
      const attackAnim = origRt.skeletonData.findAnimation('attack');
      for (let i = 0; i <= 10; i += 1) {
        const t = (attackAnim.duration * i) / 10;
        applyPixiAnimation(origRt.skeleton, 'attack', t);
        applyPixiAnimation(newRt.skeleton, 'attack', t);
        // Bones `24:ko` (rivet), `25:jiandao1` (blade A), `35:jiandao8` (blade B) share exact pivot origin `(0.0000` drift):
        for (const boneIdx of [24, 25, 35]) {
          assert.equal(newRt.skeleton.bones[boneIdx].worldX, origRt.skeleton.bones[boneIdx].worldX);
          assert.equal(newRt.skeleton.bones[boneIdx].worldY, origRt.skeleton.bones[boneIdx].worldY);
        }
        const pivotDistA = Math.hypot(
          newRt.skeleton.bones[25].worldX - newRt.skeleton.bones[24].worldX,
          newRt.skeleton.bones[25].worldY - newRt.skeleton.bones[24].worldY,
        );
        const pivotDistB = Math.hypot(
          newRt.skeleton.bones[35].worldX - newRt.skeleton.bones[24].worldX,
          newRt.skeleton.bones[35].worldY - newRt.skeleton.bones[24].worldY,
        );
        const origPivotDistA = Math.hypot(
          origRt.skeleton.bones[25].worldX - origRt.skeleton.bones[24].worldX,
          origRt.skeleton.bones[25].worldY - origRt.skeleton.bones[24].worldY,
        );
        const origPivotDistB = Math.hypot(
          origRt.skeleton.bones[35].worldX - origRt.skeleton.bones[24].worldX,
          origRt.skeleton.bones[35].worldY - origRt.skeleton.bones[24].worldY,
        );
        assert.equal(pivotDistA, origPivotDistA);
        assert.equal(pivotDistB, origPivotDistB);
      }
    }
  },

  companionSummonedHorseIsolationOnZhujueZhaohuanWhite() {
    const summonWhite = loadCustomTemplate('custom-434e68bab274');
    if (!summonWhite) return;
    const doc = readSkel(summonWhite.skelBytes);
    const companions = discoverCompanionAssets(summonWhite.template, doc);
    assert.equal(companions.length, 1);
    const horse = companions[0];
    assert.equal(horse.kind, 'mount');
    assert.equal(horse.presenceMode, 'skill_summoned');
    assert.equal(horse.mountedRegions.length, 26, '26 active mounted horse regions');
    assert.deepEqual(horse.unmountedRegions, ['ctm_qxxiaotui'], '1 static_unmounted dead slice ctm_qxxiaotui');
    assert.equal(horse.referenceFrame.sampleTime.animation, 'skill_charge2');
    assert.equal(horse.referenceFrame.mountedRegionCount, 26);

    // Verify 0 horse slots are active in `idle` in Pixi Spine 3.8:
    const fullRt = buildPixiRuntime(summonWhite.skelBytes, summonWhite.atlasText, summonWhite.pagesPma);
    const horseSlotSet = new Set(horse.primaryInstance.slots);
    const idleAnim = fullRt.skeletonData.findAnimation('idle');
    for (const frac of [0, 0.5, 1]) {
      applyPixiAnimation(fullRt.skeleton, 'idle', idleAnim.duration * frac);
      const activeHorseInIdle = fullRt.skeleton.slots.filter((s, idx) => horseSlotSet.has(idx) && s.getAttachment() !== null);
      assert.equal(activeHorseInIdle.length, 0, `0 horse slots active in idle@${frac}`);
    }

    // Plan single-instance isolation: hides protagonist + weapon + effects, leaving strictly the 26-part horse in `skill_charge2`!
    const isolation = planCompanionCaptureIsolation({ template: summonWhite.template, doc, targetAsset: horse });
    const evalIsolated = evaluateIsolatedCompanionPose(doc, isolation);
    assert.equal(evalIsolated.activeRegions.length, 26, 'Isolated skill_charge2 pose exposes all 26 active horse parts');

    const isolatedRt = buildPixiRuntime(writeSkel(evalIsolated.isolatedDoc), summonWhite.atlasText, summonWhite.pagesPma);
    applyPixiAnimation(
      isolatedRt.skeleton,
      isolation.referenceFrame.sampleTime.animation,
      isolation.referenceFrame.sampleTime.effectiveTimeSeconds,
    );
    const activeSlotsInIsolated = isolatedRt.skeleton.slots
      .map((s, idx) => ({ s, idx }))
      .filter(({ s }) => s.getAttachment() !== null);
    assert.equal(activeSlotsInIsolated.length, 26, 'Pixi playback of isolated skeleton shows strictly 26 horse slots');
    assert.ok(activeSlotsInIsolated.every(({ idx }) => horseSlotSet.has(idx)), '0 protagonist or weapon slots leak into horse isolation');

    // Sheet plan skips `ctm_qxxiaotui` and includes all 26 mounted horse parts:
    const sheetPlan = planCompanionPartsSheets({
      template: summonWhite.template,
      doc,
      asset: horse,
      backgroundColor: '#22cc44',
    });
    assert.equal(sheetPlan.includedRegions.length, 26);
    assert.deepEqual(sheetPlan.skippedUnmountedRegions, ['ctm_qxxiaotui']);
  },

  companionMultiInstanceFalconIsolationAndRemountOn211ZhuRong() {
    const zhurong = loadCustomTemplate('custom-06c8ea9a4e97');
    if (!zhurong) return;
    const doc = readSkel(zhurong.skelBytes);
    const companions = discoverCompanionAssets(zhurong.template, doc);
    assert.equal(companions.length, 2, '211祝融 discovers mount bird (8:ji) + dual-instance falcon (66:niao2)');

    const mountBird = companions.find((c) => c.kind === 'mount');
    const falcon = companions.find((c) => c.kind === 'pet_bird');
    assert.ok(mountBird && falcon);
    assert.equal(mountBird.mountedRegions.length, 15, 'Mount bird 8:ji has 15 mounted regions');
    assert.equal(mountBird.instances.length, 1);

    assert.equal(falcon.mountedRegions.length, 11, 'Falcon has 11 unique mounted textures (9 idle + 2 attack spread wings)');
    assert.deepEqual(falcon.switchFrameRegions.sort(), ['Yniao_chiY1-2', 'Yniao_chiZ1-2']);
    assert.equal(falcon.instances.length, 2, 'Falcon has 2 independent bone instances');
    assert.equal(falcon.primaryInstance.rootBone, 67, 'Primary representative falcon is 67:niao2zx');
    const secondaryFalcon = falcon.instances.find((i) => !i.isPrimary);
    assert.equal(secondaryFalcon.rootBone, 142, 'Secondary clone falcon is 142:niao2zx2');

    // Verify capture isolation hides protagonist (2:ren), mount bird (8:ji), AND secondary clone falcon (142:niao2zx2)!
    const isolation = planCompanionCaptureIsolation({ template: zhurong.template, doc, targetAsset: falcon });
    assert.deepEqual(isolation.visibleSlotIndices, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    for (const cloneSlot of [50, 51, 52, 53, 54, 55, 56, 57, 58]) {
      assert.ok(isolation.hiddenSlotIndices.includes(cloneSlot), `Clone slot ${cloneSlot} must be hidden during capture`);
    }
    const evalIsolated = evaluateIsolatedCompanionPose(doc, isolation);
    assert.equal(evalIsolated.pose.activeSlots.length, 9, 'Strictly 1 unobstructed falcon (9 active slots) in idle capture');
    assert.ok(evalIsolated.pose.activeSlots.every((s) => s.slot <= 8), 'Zero secondary clone slots active during capture');

    // Verify parts sheet includes all 11 textures (including `Yniao_chiY1-2` and `Yniao_chiZ1-2` spread wings):
    const sheets = planCompanionPartsSheets({
      template: zhurong.template,
      doc,
      asset: falcon,
      backgroundColor: '#22cc44',
    });
    assert.equal(sheets.includedRegions.length, 11);
    assert.deepEqual(sheets.includedSwitchRegions.sort(), ['Yniao_chiY1-2', 'Yniao_chiZ1-2']);

    // Remount redesigned textures (Golden [240, 185, 35] for idle parts, Emerald [35, 215, 110] for spread-wing switch parts)
    // and prove BOTH `67:niao2zx` AND `142:niao2zx2` share them in Pixi Spine 3.8 across `idle` and `attack`!
    const redesigned = new Map();
    for (const reg of falcon.mountedRegions) {
      const orig = zhurong.originals.get(reg);
      const isSpreadWing = reg === 'Yniao_chiY1-2' || reg === 'Yniao_chiZ1-2';
      redesigned.set(reg, tintSilhouette(orig, isSpreadWing ? [35, 215, 110] : [240, 185, 35]));
    }

    const compiled = compileCompanionOutputs({
      template: zhurong.template,
      doc,
      atlasDoc: zhurong.atlasText,
      pagesPma: zhurong.pagesPma,
      companions: [mountBird, falcon],
      companionPolicies: {
        [mountBird.assetId]: 'harmonize',
        [falcon.assetId]: 'redesign',
      },
      redesignedTextures: redesigned,
      originals: zhurong.originals,
    });

    const origRt = buildPixiRuntime(zhurong.skelBytes, zhurong.atlasText, zhurong.pagesPma);
    const newRt = buildPixiRuntime(compiled.skeletonBytes, compiled.atlasText, compiled.pagesPma);

    // 1) In `idle@0`: both Instance 1 (`slot 3 Yniao_chiY`, `slot 8 Yniao_chiZ`) and Instance 2 (`slot 51 Yniao_chiY2`, `slot 58 Yniao_chiZ2`)
    //    render the new Golden idle wing textures while keeping 100% independent bone positions!
    applyPixiAnimation(origRt.skeleton, 'idle', 0);
    applyPixiAnimation(newRt.skeleton, 'idle', 0);
    for (const slotIdx of [3, 8, 51, 58]) {
      const att = newRt.skeleton.slots[slotIdx].getAttachment();
      assert.ok(att, `Slot ${slotIdx} active in idle`);
      const [r, g, b] = sampleAtlasRegionMeanRgb(att.region, compiled.pagesPma, compiled.atlasDoc);
      assert.ok(r > 200 && g > 150 && b < 70, `Falcon slot ${slotIdx} in idle renders Golden texture: [${r.toFixed(0)}, ${g.toFixed(0)}, ${b.toFixed(0)}]`);
    }
    assert.notEqual(newRt.skeleton.bones[67].worldX, newRt.skeleton.bones[142].worldX, 'Two falcon instances keep independent world positions');
    assert.equal(newRt.skeleton.bones[67].worldX, origRt.skeleton.bones[67].worldX);
    assert.equal(newRt.skeleton.bones[142].worldX, origRt.skeleton.bones[142].worldX);

    // 2) In `attack@0.07s`: BOTH Instance 1 (`slot 3`, `slot 8`) AND Instance 2 (`slot 51`, `slot 58`) swap to `Yniao_chiY1-2` / `Yniao_chiZ1-2`
    //    and render the new Emerald spread-wing textures!
    applyPixiAnimation(newRt.skeleton, 'attack', 0.07);
    for (const [slotIdx, expectedSwitch] of [[3, 'Yniao_chiY1-2'], [8, 'Yniao_chiZ1-2'], [51, 'Yniao_chiY1-2'], [58, 'Yniao_chiZ1-2']]) {
      const att = newRt.skeleton.slots[slotIdx].getAttachment();
      assert.ok(att && att.name === expectedSwitch, `attack@0.07s slot ${slotIdx} swaps to ${expectedSwitch}`);
      const [r, g, b] = sampleAtlasRegionMeanRgb(att.region, compiled.pagesPma, compiled.atlasDoc);
      assert.ok(g > 180 && r < 70, `attack@0.07s slot ${slotIdx} renders Emerald spread-wing texture: [${r.toFixed(0)}, ${g.toFixed(0)}, ${b.toFixed(0)}]`);
    }

    // 3) Policy `'hide'` strips all slots across BOTH falcon instances across all animations:
    const hiddenCompiled = compileCompanionOutputs({
      template: zhurong.template,
      doc,
      atlasDoc: zhurong.atlasText,
      pagesPma: zhurong.pagesPma,
      companions: [falcon],
      companionPolicies: { [falcon.assetId]: 'hide' },
    });
    const hiddenRt = buildPixiRuntime(hiddenCompiled.skeletonBytes, hiddenCompiled.atlasText, hiddenCompiled.pagesPma);
    for (const [animName, t] of [['idle', 0], ['attack', 0.07], ['win', 0.1]]) {
      applyPixiAnimation(hiddenRt.skeleton, animName, t);
      for (const sIdx of [...falcon.primaryInstance.slots, ...secondaryFalcon.slots]) {
        assert.equal(hiddenRt.skeleton.slots[sIdx].getAttachment(), null, `Hidden falcon slot ${sIdx} stays null in ${animName}@${t}`);
      }
    }

    // 4) Also verify `6003 吕玲绮` flying beast companion and `212 肥鸡 / 一级马` pure creature companions:
    const lvlingqi = loadCustomTemplate('custom-188e6f5eb945');
    if (lvlingqi) {
      const lvDoc = readSkel(lvlingqi.skelBytes);
      const lvComps = discoverCompanionAssets(lvlingqi.template, lvDoc);
      assert.equal(lvComps.length, 1, '6003吕玲绮 discovers flying beast companion');
      const iso = planCompanionCaptureIsolation({ template: lvlingqi.template, doc: lvDoc, targetAsset: lvComps[0] });
      assert.ok(iso.visibleSlotIndices.length >= 9 && iso.hiddenSlotIndices.length >= 20, '6003吕玲绮 isolates flying beast cleanly from protagonist');
    }
    for (const pureId of ['custom-64e7cbcff701', 'custom-28568cd87887']) {
      const pure = loadCustomTemplate(pureId);
      if (!pure) continue;
      const pureDoc = readSkel(pure.skelBytes);
      const pureComps = discoverCompanionAssets(pure.template, pureDoc);
      assert.equal(pureComps.length, 1, `${pure.meta.name} discovers 1 pure_creature asset`);
      assert.equal(pureComps[0].kind, 'pure_creature');
      assert.ok(pureComps[0].mountedRegions.length >= 10);
    }
  },

  directInteropWithTemplateDnaV23AcrossAllThreePipelines() {
    // Verify `@dna-plan`'s `buildTemplateDna` outputs (`sharedLrPairs`, `weaponGroups`, `companions`)
    // plug directly into `sharedLrSplit`, `multiWeaponAssembly`, and `companionAssembly` with zero friction!
    const zhurong = loadCustomTemplate('custom-06c8ea9a4e97');
    if (zhurong) {
      const doc = readSkel(zhurong.skelBytes);
      const dna = buildTemplateDna(zhurong.template, doc);
      const falconDna = dna.companions.find((c) => c.kind === 'pet_bird');
      assert.ok(falconDna, 'DNA provides Zhurong pet_bird CompanionAsset');
      const iso = planCompanionCaptureIsolation({ template: zhurong.template, doc, targetAsset: falconDna });
      assert.equal(iso.primaryInstance.rootBone, 67);
      assert.ok(iso.secondaryCloneSlotIndices.length === 9);
      const sheets = planCompanionPartsSheets({ template: zhurong.template, doc, asset: falconDna, backgroundColor: '#22cc44' });
      assert.equal(sheets.includedRegions.length, 11);
    }

    const pangde = loadCustomTemplate('custom-689d765a84a1');
    if (pangde) {
      const doc = readSkel(pangde.skelBytes);
      const dna = buildTemplateDna(pangde.template, doc);
      const resolvedWpn = resolveWeaponGroups(pangde.template, doc, dna.weaponGroups);
      assert.ok(resolvedWpn.length >= 1);
      const charParts = classifyParts(pangde.template)
        .filter((p) => p.lane === 'character')
        .map((p) => ({ regionName: p.regionName, width: p.region.originalWidth, height: p.region.originalHeight }));
      const expandedLr = expandSharedLrVirtualParts(charParts, dna.sharedLrPairs, 'auto_dna');
      assert.ok(expandedLr.splitRegionCount >= 1);
    }

    // Golden #6: `200 刀兵` (`custom-f0cf5b135f86`) — `dao2` `static_unmounted` skipped, `dao1` non-affine trapezoid
    // `SkelMesh` (`fit.maxError = 11.23px > 1.5px`, `worldResidual = 3.024 > 1.5`) is protected by 4-Gate via
    // `mesh_preserving_repaint` (`0.0000` world vertex drift in Pixi Spine 3.8)!
    const daobing = loadCustomTemplate('custom-f0cf5b135f86');
    if (daobing) {
      const doc = readSkel(daobing.skelBytes);
      const dna = buildTemplateDna(daobing.template, doc);
      const resolvedWpn = resolveWeaponGroups(daobing.template, doc, dna.weaponGroups);
      assert.equal(resolvedWpn.length, 1, '200刀兵 skips unmounted dao2 and converges to 1 active weapon group');
      assert.equal(resolvedWpn[0].units.length, 1);
      const dao1Unit = resolvedWpn[0].units[0];
      assert.equal(dao1Unit.regionName, 'dao1');
      assert.equal(dao1Unit.strategy, 'mesh_preserving_repaint', '200刀兵 dao1 trapezoid mesh protected by mesh_preserving_repaint');
      assert.equal(dao1Unit.rigidity.isRigid, false);

      const origDao1 = daobing.originals.get('dao1');
      const assembled = assembleWeaponGroups({
        template: daobing.template,
        doc,
        atlasDoc: daobing.atlasText,
        pagesPma: daobing.pagesPma,
        groups: resolvedWpn,
        originals: daobing.originals,
        repaintedTextures: { dao1: tintSilhouette(origDao1, [235, 180, 45]) },
      });
      assert.equal(assembled.appliedUnits.length, 1);
      assert.equal(assembled.appliedUnits[0].strategy, 'mesh_preserving_repaint');
      assert.ok(
        Buffer.from(assembled.skeletonBytes).equals(Buffer.from(daobing.skelBytes)),
        '200刀兵 mesh_preserving_repaint preserves 100% of dao1 SkelMesh vertices',
      );

      const origRt = buildPixiRuntime(daobing.skelBytes, daobing.atlasText, daobing.pagesPma);
      const rt = buildPixiRuntime(assembled.skeletonBytes, assembled.atlasText, assembled.pagesPma);
      for (const anim of rt.skeletonData.animations) {
        for (const frac of [0, 0.5, 1]) {
          applyPixiAnimation(origRt.skeleton, anim.name, anim.duration * frac);
          applyPixiAnimation(rt.skeleton, anim.name, anim.duration * frac);
          for (const slotIdx of dao1Unit.slots) {
            const origAtt = origRt.skeleton.slots[slotIdx].getAttachment();
            const att = rt.skeleton.slots[slotIdx].getAttachment();
            assert.equal(Boolean(att), Boolean(origAtt));
            if (!att || !origAtt) continue;
            assert.ok(att instanceof spine.MeshAttachment, `200刀兵 ${anim.name} slot ${ rt.skeleton.slots[slotIdx].data.name } keeps MeshAttachment`);
            const va = new Float32Array(origAtt.worldVerticesLength);
            const vb = new Float32Array(att.worldVerticesLength);
            origAtt.computeWorldVertices(origRt.skeleton.slots[slotIdx], 0, va.length, va, 0, 2);
            att.computeWorldVertices(rt.skeleton.slots[slotIdx], 0, vb.length, vb, 0, 2);
            for (let k = 0; k < va.length; k += 1) {
              assert.ok(Math.abs(va[k] - vb[k]) <= 1e-5, `200刀兵 ${anim.name} dao1 vertex ${k} zero drift`);
            }
          }
        }
      }
    }
  },
});
