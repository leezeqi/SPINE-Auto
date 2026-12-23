#!/usr/bin/env node
// Weapon-shape Task 2–3: the lossless .skel codec and the setup-pose maths, checked on every shipped
// template against the bytes on disk and against the pixi-spine 3.8 runtime the app plays with.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { codeRoot, readDistCatalog, runTests, templateAssetRoot } from './reskin-test-lib.mjs';
import { deformTargets, readSkel, refString, writeSkel } from '../src/modules/reskin/skel/codec.ts';
import { createSkeletonEvaluator, dominantBoneShare, meshSetupPointsInBone, setupWorldTransforms, setupWorldTransformsUnconstrained, skelAnimationDuration } from '../src/modules/reskin/skel/pose.ts';

globalThis.self ??= globalThis; globalThis.window ??= globalThis;
const quiet = console.error; console.error = (...args) => { if (!String(args[0]).includes('3.8.75 is deprecated')) quiet(...args); };
const spine = await import(pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', '@pixi-spine', 'runtime-3.8', 'lib', 'index.mjs')).href);

export const templates = readDistCatalog().templates;
export const skelBytes = (template) => new Uint8Array(fs.readFileSync(path.join(templateAssetRoot, template.templateId, template.version, ...template.runtimeSets[0].skeletonPath.split('/'))));
const loader = {
  newRegionAttachment: (_s, name, p) => Object.assign(new spine.RegionAttachment(name), { path: p }),
  newMeshAttachment: (_s, name, p) => Object.assign(new spine.MeshAttachment(name), { path: p }),
  newBoundingBoxAttachment: (_s, name) => new spine.BoundingBoxAttachment(name),
  newPathAttachment: (_s, name) => new spine.PathAttachment(name),
  newPointAttachment: (_s, name) => new spine.PointAttachment(name),
  newClippingAttachment: (_s, name) => new spine.ClippingAttachment(name),
};
export const pixiData = (bytes) => new spine.SkeletonBinary(loader).readSkeletonData(bytes);
const base = await import(pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', '@pixi-spine', 'base', 'lib', 'index.mjs')).href);
base.settings.yDown = false; // compare in Spine's own y-up space
/** The skeleton in its true setup pose (including all IK, Transform, and Path constraints). */
export function pixiSetupSkeleton(bytes, { stripConstraints = false } = {}) {
  const data = pixiData(bytes);
  if (stripConstraints) {
    data.ikConstraints.length = 0; data.transformConstraints.length = 0; data.pathConstraints.length = 0;
  }
  const skeleton = new spine.Skeleton(data);
  skeleton.setToSetupPose(); skeleton.updateWorldTransform();
  return skeleton;
}
const pixiType = (attachment) => (attachment instanceof spine.RegionAttachment ? 'region' : attachment instanceof spine.MeshAttachment ? 'mesh' : attachment instanceof spine.BoundingBoxAttachment ? 'boundingbox'
  : attachment instanceof spine.PathAttachment ? 'path' : attachment instanceof spine.PointAttachment ? 'point' : 'clipping');

await runTests({
  roundTripIsByteIdenticalForAllTemplates() {
    assert.equal(templates.length, 17);
    for (const template of templates) {
      const bytes = skelBytes(template);
      const written = writeSkel(readSkel(bytes));
      assert.equal(written.length, bytes.length, `${template.templateId}: length`);
      assert.ok(Buffer.from(written).equals(Buffer.from(bytes)), `${template.templateId}: bytes differ`);
    }
  },
  docMatchesPixiSpine() {
    for (const template of templates) {
      const bytes = skelBytes(template);
      const doc = readSkel(bytes), data = pixiData(bytes);
      assert.deepEqual(doc.bones.map((bone) => bone.name), data.bones.map((bone) => bone.name), `${template.templateId}: bones`);
      assert.deepEqual(doc.slots.map((slot) => slot.name), data.slots.map((slot) => slot.name), `${template.templateId}: slots`);
      assert.equal(doc.skins.length, data.skins.length, `${template.templateId}: skins`);
      doc.skins.forEach((skin, skinIndex) => {
        const mine = skin.slots.flatMap((group) => group.entries.map((entry) => `${group.slot}/${refString(doc, entry.key)}/${entry.attachment.type === 'linkedmesh' ? 'mesh' : entry.attachment.type}`)).sort();
        const theirs = data.skins[skinIndex].attachments.flatMap((entries, slot) => Object.entries(entries ?? {}).map(([name, attachment]) => `${slot}/${name}/${pixiType(attachment)}`)).sort();
        assert.deepEqual(mine, theirs, `${template.templateId}: skin ${skinIndex} attachments`);
        for (const group of skin.slots) for (const entry of group.entries) {
          if (entry.attachment.type !== 'mesh') continue;
          const pixi = data.skins[skinIndex].getAttachment(group.slot, refString(doc, entry.key));
          assert.deepEqual(entry.attachment.uvs, [...pixi.regionUVs], `${template.templateId}: uvs of ${refString(doc, entry.key)}`);
        }
      });
      assert.deepEqual(doc.animations.map((animation) => animation.name), data.animations.map((animation) => animation.name), `${template.templateId}: animations`);
    }
  },
  deformTimelinesFound() {
    const doc = readSkel(skelBytes(templates.find((template) => template.templateId === '205张让')));
    const fuchen = doc.animations.flatMap(deformTargets).filter((target) => refString(doc, target.key) === 'fuchen1');
    assert.equal(fuchen.length, 4);
  },
  setupPoseMatchesPixiSpine() {
    // Full Spine 3.8 setup pose (including IK, Transform, and Path constraints), in Spine's own y-up space,
    // verified across all 17 built-in templates AND all uploaded custom templates if present.
    const allSkels = templates.map((t) => ({ label: t.templateId, bytes: skelBytes(t) }));
    const customRoot = path.resolve(codeRoot, '..', 'assets', 'templates');
    if (fs.existsSync(customRoot)) {
      for (const dir of fs.readdirSync(customRoot)) {
        const exportDir = path.join(customRoot, dir, 'files', 'export');
        if (!fs.existsSync(exportDir)) continue;
        const skelName = fs.readdirSync(exportDir).find((n) => /\.skel(?:\.bytes)?$/iu.test(n));
        if (skelName) allSkels.push({ label: `${dir}/${skelName}`, bytes: new Uint8Array(fs.readFileSync(path.join(exportDir, skelName))) });
      }
    }
    for (const { label: tplLabel, bytes } of allSkels) {
      const doc = readSkel(bytes);
      const mine = setupWorldTransforms(doc);
      const skeleton = pixiSetupSkeleton(bytes);
      skeleton.bones.forEach((bone, index) => {
        if (!bone.active) return;
        const m = bone.matrix, w = mine[index];
        for (const [label, a, b, tolerance] of [['a', w.a, m.a, 1e-3], ['b', w.b, m.c, 1e-3], ['c', w.c, m.b, 1e-3], ['d', w.d, m.d, 1e-3], ['x', w.worldX, m.tx, 5e-3], ['y', w.worldY, m.ty, 5e-3]]) {
          assert.ok(Math.abs(a - b) <= tolerance, `${tplLabel} setup bone ${bone.data.name} ${label}: ${a} vs ${b}`);
        }
      });
      // Verify constrained animation playback at start, midpoint, and end of idle/first animation against @pixi-spine/runtime-3.8!
      const anim = doc.animations.find((a) => a.name === 'idle') ?? doc.animations[0];
      if (anim?.name) {
        const dur = skelAnimationDuration(anim);
        const evalSkel = createSkeletonEvaluator(doc);
        const pixiAnimData = pixiData(bytes);
        const pixiAnim = pixiAnimData.findAnimation(anim.name);
        for (const t of [0, dur * 0.5, dur]) {
          evalSkel.setToSetupPose();
          evalSkel.applyAnimation(anim.name, t, false);
          const animMine = evalSkel.updateWorldTransform();
          const pSkel = new spine.Skeleton(pixiAnimData);
          pSkel.setToSetupPose();
          pixiAnim.apply(pSkel, 0, t, false, [], 1, 0, 0);
          pSkel.updateWorldTransform();
          pSkel.bones.forEach((bone, index) => {
            if (!bone.active) return;
            const m = bone.matrix, w = animMine[index];
            assert.ok(Math.abs(w.worldX - m.tx) <= 1e-2 && Math.abs(w.worldY - m.ty) <= 1e-2, `${tplLabel} anim ${anim.name}@${t.toFixed(3)} bone ${bone.data.name}: (${w.worldX},${w.worldY}) vs (${m.tx},${m.ty})`);
          });
        }
      }
      // Also verify unconstrained helper stays intact.
      const mineRaw = setupWorldTransformsUnconstrained(doc);
      assert.equal(mineRaw.length, doc.bones.length);
    }
  },
  meshPointsMatchPixiSpine() {
    const template = templates.find((entry) => entry.templateId === '205张让');
    const bytes = skelBytes(template);
    const doc = readSkel(bytes);
    const slotIndex = doc.slots.findIndex((slot) => slot.name === 'fuchen1');
    const mesh = doc.skins[0].slots.find((group) => group.slot === slotIndex).entries.find((entry) => refString(doc, entry.key) === 'fuchen1').attachment;
    const world = setupWorldTransforms(doc);
    const slotBone = doc.slots[slotIndex].bone;
    const local = meshSetupPointsInBone(doc, mesh, slotBone, slotBone);
    const skeleton = pixiSetupSkeleton(bytes);
    const slot = skeleton.slots[slotIndex];
    const pixiMesh = skeleton.data.defaultSkin.getAttachment(slotIndex, 'fuchen1');
    const out = new Float32Array(pixiMesh.worldVerticesLength);
    pixiMesh.computeWorldVertices(slot, 0, pixiMesh.worldVerticesLength, out, 0, 2);
    const w = world[slotBone];
    local.forEach(([x, y], index) => {
      const wx = w.a * x + w.b * y + w.worldX, wy = w.c * x + w.d * y + w.worldY;
      assert.ok(Math.abs(wx - out[index * 2]) < 1e-3 && Math.abs(wy - out[index * 2 + 1]) < 1e-3, `vertex ${index}: ${wx},${wy} vs ${out[index * 2]},${out[index * 2 + 1]}`);
    });
    assert.ok(dominantBoneShare(mesh, slotBone) > 0 && dominantBoneShare(mesh, slotBone) <= 1, 'share in (0, 1]');
  },
});
