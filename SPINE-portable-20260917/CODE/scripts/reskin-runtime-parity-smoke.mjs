#!/usr/bin/env node
// Stage 0 regression suite:
// 1. Cross-engine parity between Pixi Spine 3.8 runtime and pure-TS `createSkeletonEvaluator`
//    across all shipped `dist/template-assets` templates + all uploaded `assets/templates/custom-*` templates
//    (covering Bezier last-segment interpolation, IK/Transform/Path constraints, deform, and drawOrder).
// 2. Unified 6-mode `AnimationSamplingMode` (`setup_pose`, `before_key`, `at_key`, `after_key`,
//    `continuous`, `animation_end`) boundary verification across all discrete attachment & drawOrder switch keyframes,
//    including `t = 0` vs `setup_pose` and end-of-animation float32 duration boundaries (`227长戟兵 win`, `234孟获 attack`, etc.).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { codeRoot, readDistCatalog, runTests, templateAssetRoot } from './reskin-test-lib.mjs';
import { meshWorldPoints } from '../src/modules/reskin/core/poseGeometry.ts';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import {
  createSkeletonEvaluator,
  evaluateSpineCurvePercent,
  skelAnimationDuration,
} from '../src/modules/reskin/skel/evaluator.ts';
import {
  collectAnimationSwitchTimes,
  evaluateSampledPose,
  resolveAnimationSampleTime,
} from '../src/modules/reskin/skel/sampleTime.ts';

globalThis.self ??= globalThis;
globalThis.window ??= globalThis;
const quietError = console.error;
console.error = (...args) => {
  if (!String(args[0]).includes('3.8.75 is deprecated')) quietError(...args);
};

const npmUrl = (...parts) => pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', ...parts)).href;
const pixiSpine = await import(npmUrl('@pixi-spine', 'runtime-3.8', 'lib', 'index.mjs'));
const pixiBase = await import(npmUrl('@pixi-spine', 'base', 'lib', 'index.mjs'));
pixiBase.settings.yDown = false;

const attachmentLoader = {
  newRegionAttachment: (_s, name, p) => Object.assign(new pixiSpine.RegionAttachment(name), { path: p }),
  newMeshAttachment: (_s, name, p) => Object.assign(new pixiSpine.MeshAttachment(name), { path: p }),
  newBoundingBoxAttachment: (_s, name) => new pixiSpine.BoundingBoxAttachment(name),
  newPathAttachment: (_s, name) => new pixiSpine.PathAttachment(name),
  newPointAttachment: (_s, name) => new pixiSpine.PointAttachment(name),
  newClippingAttachment: (_s, name) => new pixiSpine.ClippingAttachment(name),
};

function loadAllTemplateFixtures() {
  const fixtures = [];

  for (const tpl of readDistCatalog().templates) {
    const skelRel = tpl.runtimeSets[0].skeletonPath.split('/');
    const skelFile = path.join(templateAssetRoot, tpl.templateId, tpl.version, ...skelRel);
    fixtures.push({
      source: 'dist',
      id: tpl.templateId,
      name: tpl.templateKey,
      bytes: new Uint8Array(fs.readFileSync(skelFile)),
    });
  }

  const customRoot = path.resolve(codeRoot, '..', 'assets', 'templates');
  if (fs.existsSync(customRoot)) {
    for (const entry of fs.readdirSync(customRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('custom-')) continue;
      const folder = path.join(customRoot, entry.name);
      const metaFile = path.join(folder, 'template.json');
      if (!fs.existsSync(metaFile)) continue;
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      const verFile = path.join(folder, 'versions', `${meta.version}.json`);
      if (!fs.existsSync(verFile)) continue;
      const tpl = JSON.parse(fs.readFileSync(verFile, 'utf8'));
      const skelEntry = tpl.files?.find((f) => f.kind === 'skeleton');
      if (!skelEntry) continue;
      const skelPath = path.join(folder, 'files', skelEntry.relativePath);
      if (!fs.existsSync(skelPath)) continue;
      fixtures.push({
        source: 'custom',
        id: entry.name,
        name: tpl.templateKey ?? meta.displayName ?? entry.name,
        bytes: new Uint8Array(fs.readFileSync(skelPath)),
      });
    }
  }

  return fixtures;
}

const SAMPLE_HZ = 30;
const MIN_COMBINED_ALPHA = 0.02;
const MAX_ALLOWED_WORLD_ERROR = 0.01;

function collectAnimationSampleTimes(anim) {
  const end = skelAnimationDuration(anim);
  const ticks = Array.from({ length: Math.floor(end * SAMPLE_HZ) + 1 }, (_, i) => i / SAMPLE_HZ);
  const sampleTimelineGroup = (groups) =>
    groups.flatMap((g) => g.timelines.flatMap((tl) => tl.frames.map((f) => f.values[0])));
  const times = new Set([
    0,
    end,
    ...ticks,
    ...sampleTimelineGroup(anim.bones),
    ...sampleTimelineGroup(anim.paths),
    ...sampleTimelineGroup(anim.slots),
    ...anim.drawOrder.map((k) => k.time),
    ...anim.events.map((k) => k.time),
    ...[...anim.ik, ...anim.transform].flatMap((tl) => tl.frames.map((k) => k.values[0])),
    ...anim.deform.flatMap((layer) =>
      layer.slots.flatMap((s) => s.attachments.flatMap((a) => a.frames.map((k) => k.time))),
    ),
  ]);
  return [...times].filter((t) => typeof t === 'number' && Number.isFinite(t) && t >= 0).sort((a, b) => a - b);
}

function geometryErrorWorld(pixiAtt, pixiSlot, skelDef, boneIndex, worldBones, deformOffsets) {
  let max = 0;
  if (skelDef.type === 'mesh' && pixiAtt instanceof pixiSpine.MeshAttachment) {
    const world = new Float32Array(pixiAtt.worldVerticesLength);
    pixiAtt.computeWorldVertices(pixiSlot, 0, world.length, world, 0, 2);
    const tsPts = meshWorldPoints(skelDef, boneIndex, worldBones, deformOffsets);
    assert.equal(tsPts.length * 2, world.length, `mesh vertex count mismatch on ${pixiAtt.name}`);
    for (let i = 0; i < tsPts.length; i += 1) {
      const err = Math.hypot(tsPts[i][0] - world[2 * i], tsPts[i][1] - world[2 * i + 1]);
      if (err > max) max = err;
    }
    return max;
  }
  if (skelDef.type === 'region' && pixiAtt instanceof pixiSpine.RegionAttachment) {
    const rad = (pixiAtt.rotation * Math.PI) / 180;
    const co = Math.cos(rad);
    const si = Math.sin(rad);
    const m = pixiSlot.bone.matrix;
    const b = worldBones[boneIndex];
    for (const dx of [-0.5, 0.5]) {
      for (const dy of [-0.5, 0.5]) {
        const x = pixiAtt.x + dx * pixiAtt.width * pixiAtt.scaleX * co - dy * pixiAtt.height * pixiAtt.scaleY * si;
        const y = pixiAtt.y + dx * pixiAtt.width * pixiAtt.scaleX * si + dy * pixiAtt.height * pixiAtt.scaleY * co;
        const err = Math.hypot(
          (m.a - b.a) * x + (m.c - b.b) * y + (m.tx - b.worldX),
          (m.b - b.c) * x + (m.d - b.d) * y + (m.ty - b.worldY),
        );
        if (err > max) max = err;
      }
    }
    return max;
  }
  return null;
}

function pixiDiscreteState(skeleton) {
  return {
    attachments: skeleton.slots.map((slot) => slot.getAttachment()?.name ?? null),
    order: skeleton.drawOrder.map((slot) => slot.data.index).join(','),
  };
}

function statesDiffer(a, b) {
  return a.order !== b.order || a.attachments.some((name, idx) => name !== b.attachments[idx]);
}

const fixtures = loadAllTemplateFixtures();

await runTests({
  bezierLastSegmentDoesNotPrematurelyReturnPrevY() {
    // When forward-difference accumulates `x >= 1.0` due to float rounding on the 10th step while `percent` is in `(prevX, 1)`,
    // `evaluateSpineCurvePercent` must interpolate along `(prevX, prevY) -> (1, 1)` rather than snapping back to `prevY`.
    const curve = { type: 2, bezier: [0.25, 0.0, 0.99, 0.15] };
    const p99 = evaluateSpineCurvePercent(curve, 0.995);
    const p95 = evaluateSpineCurvePercent(curve, 0.95);
    const p100 = evaluateSpineCurvePercent(curve, 1.0);
    assert.ok(p99 > p95, `expected monotonic progression near x->1: f(0.995)=${p99} > f(0.95)=${p95}`);
    assert.ok(p99 <= p100 && p100 > 0.99, `expected smooth convergence to 1: f(0.995)=${p99}, f(1)=${p100}`);
  },

  sampleTimeResolverCoversAllSixBoundaryModes() {
    const switchTimes = [0, 0.133333340287, 0.6, 2.33333325386];
    const duration = 2.33333325386;

    const setup = resolveAnimationSampleTime(
      { animation: 'attack', sourceTimeSeconds: 0.5, samplingMode: 'setup_pose' },
      { durationSeconds: duration, switchTimes },
    );
    assert.equal(setup.applyAnimation, false);
    assert.equal(setup.effectiveMode, 'setup_pose');
    assert.equal(setup.boundaryState, 'setup_pose_unanimated');

    const beforeZero = resolveAnimationSampleTime(
      { animation: 'attack', sourceTimeSeconds: 0, samplingMode: 'before_key' },
      { durationSeconds: duration, switchTimes },
    );
    assert.equal(beforeZero.applyAnimation, false, 'before_key at t=0 must evaluate unanimated setup pose');
    assert.equal(beforeZero.boundaryState, 'at_zero_uses_setup_pose');

    const keyT = 0.133333340287;
    const beforeSwitch = resolveAnimationSampleTime(
      { animation: 'attack', sourceTimeSeconds: keyT, samplingMode: 'before_key' },
      { durationSeconds: duration, switchTimes },
    );
    assert.equal(beforeSwitch.applyAnimation, true);
    assert.ok(beforeSwitch.effectiveTimeSeconds > 0 && beforeSwitch.effectiveTimeSeconds < keyT);

    const atSwitch = resolveAnimationSampleTime(
      { animation: 'attack', sourceTimeSeconds: keyT, samplingMode: 'at_key' },
      { durationSeconds: duration, switchTimes },
    );
    assert.equal(atSwitch.applyAnimation, true);
    assert.ok(
      atSwitch.effectiveTimeSeconds >= keyT && atSwitch.effectiveTimeSeconds < 0.6,
      `at_key must land >= ${keyT} and < 0.6, got ${atSwitch.effectiveTimeSeconds}`,
    );

    const atEnd = resolveAnimationSampleTime(
      { animation: 'win', sourceTimeSeconds: duration, samplingMode: 'at_key' },
      { durationSeconds: duration, switchTimes },
    );
    assert.equal(atEnd.effectiveMode, 'animation_end');
    assert.equal(atEnd.effectiveTimeSeconds, duration, 'end keyframe must preserve raw float duration');
    assert.ok(
      atEnd.effectiveTimeMicros <= Math.round(duration * 1e6),
      'effectiveTimeMicros must not exceed rounded animationDurationMicros',
    );
  },

  pixiSpineAndPureTsEvaluatorMatchAcrossEntireLibrary() {
    assert.ok(fixtures.length >= 17, `expected at least 17 dist templates, got ${fixtures.length}`);
    let totalAnimations = 0;
    let totalSamples = 0;
    let stateMismatches = 0;
    let globalPeakError = 0;
    let globalPeakDetail = null;

    for (const fixture of fixtures) {
      const doc = readSkel(fixture.bytes);
      const evaluator = createSkeletonEvaluator(doc);
      const skelData = new pixiSpine.SkeletonBinary(attachmentLoader).readSkeletonData(fixture.bytes);
      const skeleton = new pixiSpine.Skeleton(skelData);

      for (const skelAnim of doc.animations) {
        totalAnimations += 1;
        const pixiAnim = skelData.findAnimation(skelAnim.name);
        assert.ok(pixiAnim, `missing Pixi animation ${skelAnim.name} in ${fixture.name}`);

        for (const t of collectAnimationSampleTimes(skelAnim)) {
          totalSamples += 1;
          skeleton.setToSetupPose();
          pixiAnim.apply(skeleton, 0, t, false, [], 1, 0, 0);
          skeleton.updateWorldTransform();

          evaluator.setToSetupPose();
          evaluator.applyAnimation(skelAnim.name, t, false);
          const pose = evaluator.snapshot();

          const activeMap = new Map(pose.activeSlots.map((it) => [it.slot, it.attachment]));
          const orderDiff = skeleton.drawOrder.some((s, i) => s.data.index !== pose.drawOrder[i]);
          const attDiff = skeleton.slots.some((s, i) => (s.getAttachment()?.name ?? null) !== (activeMap.get(i) ?? null));
          if (orderDiff || attDiff) stateMismatches += 1;

          for (const { slot: slotIdx, attachment: attName } of pose.activeSlots) {
            const pixiSlot = skeleton.slots[slotIdx];
            const pixiAtt = pixiSlot.getAttachment();
            if (!pixiAtt || !pixiSlot.bone.active || pixiSlot.color.a * (pixiAtt.color?.a ?? 1) <= MIN_COMBINED_ALPHA) {
              continue;
            }
            const skelDef = evaluator.getAttachment(slotIdx, attName)?.attachment;
            if (!skelDef || pixiAtt.name !== attName) continue;
            const deform = skelDef.type === 'mesh' ? evaluator.getDeform(slotIdx, attName) : null;
            const err = geometryErrorWorld(pixiAtt, pixiSlot, skelDef, doc.slots[slotIdx].bone, pose.bones, deform);
            if (err === null) continue;
            if (err > globalPeakError) {
              globalPeakError = err;
              globalPeakDetail = {
                source: fixture.source,
                template: fixture.name,
                animation: skelAnim.name,
                time: t,
                slot: slotIdx,
                attachment: attName,
                error: err,
              };
            }
          }
        }
      }
    }

    assert.equal(stateMismatches, 0, `expected 0 discrete attachment/drawOrder mismatches across ${totalSamples} frames`);
    assert.ok(
      globalPeakError <= MAX_ALLOWED_WORLD_ERROR,
      `cross-engine vertex error ${globalPeakError} exceeded ${MAX_ALLOWED_WORLD_ERROR}: ${JSON.stringify(globalPeakDetail)}`,
    );
    process.stdout.write(
      `  [metrics] parity checked ${fixtures.length} templates / ${totalAnimations} animations / ${totalSamples} frames, `
      + `peakError=${globalPeakError.toFixed(6)} world units\n`,
    );
  },

  discreteKeyframeSwitchAndEndBoundarySamplingZeroErrorsAcrossLibrary() {
    let checkedKeys = 0;
    let endKeys = 0;
    let zeroDiffSetupKeys = 0;
    let atKeyMismatches = 0;
    let beforeKeyFailures = 0;
    let cpuVsPixiSampleMismatches = 0;

    for (const fixture of fixtures) {
      const doc = readSkel(fixture.bytes);
      const skelData = new pixiSpine.SkeletonBinary(attachmentLoader).readSkeletonData(fixture.bytes);
      const skeleton = new pixiSpine.Skeleton(skelData);
      const state = new pixiSpine.AnimationState(new pixiSpine.AnimationStateData(skeleton.data));

      const evalPixiState = (animName, resolved) => {
        state.clearTracks();
        skeleton.setToSetupPose();
        if (resolved.applyAnimation) {
          state.setAnimation(0, animName, false);
          state.update(resolved.effectiveTimeSeconds);
          state.apply(skeleton);
        }
        skeleton.updateWorldTransform();
        // Mirror `browserCapture.ts` `spine.update(0)` second tick
        state.update(0);
        state.apply(skeleton);
        skeleton.updateWorldTransform();
        return pixiDiscreteState(skeleton);
      };

      const evalPixiExactFloat = (animName, exactT) => {
        state.clearTracks();
        skeleton.setToSetupPose();
        state.setAnimation(0, animName, false);
        state.update(exactT);
        state.apply(skeleton);
        skeleton.updateWorldTransform();
        state.update(0);
        state.apply(skeleton);
        skeleton.updateWorldTransform();
        return pixiDiscreteState(skeleton);
      };

      skeleton.setToSetupPose();
      skeleton.updateWorldTransform();
      const pureSetupState = pixiDiscreteState(skeleton);

      for (const skelAnim of doc.animations) {
        const pixiAnim = skelData.findAnimation(skelAnim.name);
        const durationSeconds = pixiAnim.duration;
        const switchTimes = collectAnimationSwitchTimes(skelAnim);

        for (let i = 0; i < switchTimes.length; i += 1) {
          const t = switchTimes[i];
          checkedKeys += 1;
          if (t === durationSeconds) endKeys += 1;

          const exactAtT = evalPixiExactFloat(skelAnim.name, t);
          const resolvedAt = resolveAnimationSampleTime(
            { animation: skelAnim.name, sourceTimeSeconds: t, samplingMode: 'at_key' },
            { durationSeconds, switchTimes },
          );
          const sampledAt = evalPixiState(skelAnim.name, resolvedAt);
          if (statesDiffer(exactAtT, sampledAt)) {
            atKeyMismatches += 1;
          }

          // Cross-check CPU `evaluateSampledPose` discrete state against Pixi `AnimationState`
          const { pose: cpuPose } = evaluateSampledPose(
            doc,
            { animation: skelAnim.name, sourceTimeSeconds: t, samplingMode: 'at_key' },
            { switchTimes },
          );
          const cpuActive = new Map(cpuPose.activeSlots.map((it) => [it.slot, it.attachment]));
          const cpuState = {
            attachments: doc.slots.map((_, idx) => cpuActive.get(idx) ?? null),
            order: cpuPose.drawOrder.join(','),
          };
          if (statesDiffer(exactAtT, cpuState)) {
            cpuVsPixiSampleMismatches += 1;
          }

          // Verify `before_key`
          const resolvedBefore = resolveAnimationSampleTime(
            { animation: skelAnim.name, sourceTimeSeconds: t, samplingMode: 'before_key' },
            { durationSeconds, switchTimes },
          );
          const sampledBefore = evalPixiState(skelAnim.name, resolvedBefore);
          if (t === 0) {
            if (statesDiffer(exactAtT, pureSetupState)) zeroDiffSetupKeys += 1;
            if (statesDiffer(sampledBefore, pureSetupState)) beforeKeyFailures += 1;
          } else {
            const expectedBefore = i === 0 ? pureSetupState : evalPixiExactFloat(skelAnim.name, switchTimes[i - 1]);
            // Only slots/drawOrder touched at `t` without intermediate changes since `switchTimes[i - 1]` must match `expectedBefore`!
            if (statesDiffer(sampledBefore, expectedBefore)) beforeKeyFailures += 1;
          }
        }
      }
    }

    assert.equal(atKeyMismatches, 0, `expected 0 at_key/animation_end switch mismatches, got ${atKeyMismatches}`);
    assert.equal(cpuVsPixiSampleMismatches, 0, `expected 0 CPU vs Pixi sampled keyframe mismatches, got ${cpuVsPixiSampleMismatches}`);
    assert.equal(beforeKeyFailures, 0, `expected 0 before_key switch mismatches, got ${beforeKeyFailures}`);
    process.stdout.write(
      `  [metrics] boundaries checked ${checkedKeys} switch keys (endKeys=${endKeys}, zeroDiffFromSetup=${zeroDiffSetupKeys}), 0 errors\n`,
    );
  },
});
