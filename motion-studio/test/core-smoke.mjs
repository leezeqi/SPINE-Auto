// Comprehensive read-only core smoke test against real 205张让, 6025关羽, and 506魔神张角 skeletons.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSkel, writeSkel } from '../core/skel/codec.ts';
import { animationDuration, upsertAnimation } from '../core/skel/timeline.ts';
import { buildAutoRigProfile } from '../core/rig/profile.ts';
import { extractMotionSpec } from '../core/motion-spec/extract.ts';
import { applyMotionPatch } from '../core/motion-spec/patch.ts';
import { validateMotionPatchPayload, validateMotionSpecPayload, validateReviewReportPayload } from '../core/motion-spec/schema.ts';
import { compileMotionSpec } from '../core/compiler/compile.ts';
import { retargetMotion } from '../core/retarget/retarget.ts';
import { runSaGameReadyGate } from '../core/qa/gate.ts';
import { buildResponsesPayload, extractResponsesText, normalizeResponsesEndpoint, parseJsonFromModelText } from '../core/ai/client.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKUP = path.resolve(__dirname, '..', '..', 'SPINE-portable-20260917', 'assets', 'backup');

function loadTpl(name, skelFile) {
  const bytes = fs.readFileSync(path.join(BACKUP, name, 'export', skelFile));
  return { bytes, doc: readSkel(bytes) };
}

console.log('1. Testing lossless .skel round-trip on 205张让...');
const zhangRang = loadTpl('205张让', 'enemy_0205.skel.bytes');
const roundTripped = writeSkel(zhangRang.doc);
assert.equal(Buffer.compare(zhangRang.bytes, roundTripped), 0, '205张让 round-trip bytes must match verbatim');

console.log('2. Testing curated RigProfile on 205张让...');
const zrRig = buildAutoRigProfile(zhangRang.doc, '205张让');
assert.equal(zrRig.confirmedByUser, true);
assert.equal(zrRig.anchors.length, 3, 'Must detect HeadPosiAnim, BoxCenterAnim, RolePosiAnim');
assert.equal(zrRig.secondaryChains.length, 9, 'Must detect 9 curated secondary chains');
assert.ok(zrRig.roles.weapon_root === 35, 'weapon_root must map to fuchen1');

console.log('3. Testing Variant mode (extract -> patch -> compile -> SA gate)...');
const baseAttack = extractMotionSpec(zhangRang.doc, zrRig, 'attack', { targetName: 'attack_heavy_test', forVariant: true });
const patch = validateMotionPatchPayload({
  summary: '加长蓄力并加大甩拂尘幅度',
  newDuration: 1.5,
  amplitudeScale: 1.15,
  timeWarp: [
    { srcTime: 0, dstTime: 0 },
    { srcTime: 0.4, dstTime: 0.65 },
    { srcTime: 0.75, dstTime: 0.9 },
    { srcTime: 1.233, dstTime: 1.5 },
  ],
  poseDeltas: [
    { startTime: 0.3, endTime: 0.75, role: 'torso', addRotDeg: -14 },
    { startTime: 0.65, endTime: 1.05, role: 'weapon_root', addRotDeg: 28 },
    { startTime: 0.65, endTime: 1.05, role: 'l_upper_arm', addRotDeg: 20 },
  ],
  physics: [{ kind: 'weapon_tail', stiffnessScale: 0.8, dampingScale: 0.85, lagScale: 1.35, breezeAmp: 4, breezeFreq: 1.5 }],
  notes: ['测试重击变体'],
});
const variantSpec = applyMotionPatch(baseAttack, patch);
const variantAnim = compileMotionSpec(zhangRang.doc, zrRig, variantSpec);
assert.equal(variantAnim.name, 'attack_heavy_test');
assert.ok(Math.abs(animationDuration(variantAnim) - 1.5) < 0.08, `Expected ~1.5s, got ${animationDuration(variantAnim)}`);
assert.equal(variantAnim.events.length, 0, 'SA convention: zero Spine events');
assert.ok(variantAnim.deform.length > 0, 'Variant must preserve remapped base deform');
const variantQa = runSaGameReadyGate(zhangRang.doc, zrRig, variantAnim, { loop: false });
assert.equal(variantQa.passed, true, `Variant QA failed: ${JSON.stringify(variantQa.findings)}`);
console.log(`   Variant QA score=${variantQa.score} passed=${variantQa.passed} dur=${variantQa.duration.toFixed(2)}s bytes=${variantQa.roundTripBytes}`);

console.log('4. Testing Looping idle variant + periodic secondary physics seam closure...');
const idleBase = extractMotionSpec(zhangRang.doc, zrRig, 'idle', { targetName: 'idle_breeze_test', forVariant: true });
const idleAnim = compileMotionSpec(zhangRang.doc, zrRig, idleBase, { loopOverride: true, physics: { elasticity: 1.3, lagScale: 1.2, breezeAmp: 5 } });
const idleQa = runSaGameReadyGate(zhangRang.doc, zrRig, idleAnim, { loop: true });
assert.equal(idleQa.passed, true, `Idle QA failed: ${JSON.stringify(idleQa.findings)}`);
assert.ok(idleQa.metrics.loopRotErrDeg < 2.5, `Loop seam too large: ${idleQa.metrics.loopRotErrDeg}`);
console.log(`   Idle QA score=${idleQa.score} loopRotErr=${idleQa.metrics.loopRotErrDeg}° loopPosErr=${idleQa.metrics.loopPosErrPx}px`);

console.log('5. Testing Cross-template retarget (6025关羽 -> 205张让 & 506魔神张角 -> 205张让)...');
const guanYu = loadTpl('6025关羽', 'attendant_6025.skel.bytes');
const gyRig = buildAutoRigProfile(guanYu.doc, '6025关羽');
const retSpec1 = retargetMotion(guanYu.doc, gyRig, 'attack', zrRig, { targetName: 'attack_from_guanyu' });
const retAnim1 = compileMotionSpec(zhangRang.doc, zrRig, retSpec1);
const retQa1 = runSaGameReadyGate(zhangRang.doc, zrRig, retAnim1, { loop: false });
assert.equal(retQa1.passed, true, `Retarget 6025->205 QA failed: ${JSON.stringify(retQa1.findings)}`);
console.log(`   Retarget 6025->205 score=${retQa1.score} anchors=${retQa1.metrics.anchorPresentCount}/${retQa1.metrics.anchorExpectedCount}`);

const zhangJiao = loadTpl('506魔神张角', 'enemy_boss_0506.skel.bytes');
const zjRig = buildAutoRigProfile(zhangJiao.doc, '506魔神张角');
const retSpec2 = retargetMotion(zhangJiao.doc, zjRig, 'skill1', zrRig, { targetName: 'skill1_from_zhangjiao' });
const retAnim2 = compileMotionSpec(zhangRang.doc, zrRig, retSpec2);
const retQa2 = runSaGameReadyGate(zhangRang.doc, zrRig, retAnim2, { loop: false });
assert.equal(retQa2.passed, true, `Retarget 506->205 QA failed: ${JSON.stringify(retQa2.findings)}`);
console.log(`   Retarget 506->205 (130->66 bones) score=${retQa2.score} zjChains=${zjRig.secondaryChains.length}`);

console.log('6. Testing Text-to-Motion schema + IK foot pin + compile + binary write...');
const textSpec = validateMotionSpecPayload({
  name: 'skill2_text_test',
  duration: 1.4,
  loop: false,
  beats: [
    { start: 0, end: 0.45, phase: 'anticipation', note: '蓄力下蹲后仰' },
    { start: 0.45, end: 0.65, phase: 'burst', note: '前扑甩拂尘' },
    { start: 0.65, end: 0.85, phase: 'hitstop', note: '顿帧定格' },
    { start: 0.85, end: 1.4, phase: 'recover', note: '收招回站姿' },
  ],
  keyposes: [
    {
      time: 0,
      easingOut: 'anticipate',
      bones: [{ role: 'pelvis', rotDeg: 0, tx: 0, ty: 0 }, { role: 'torso', rotDeg: 0 }, { role: 'l_upper_arm', rotDeg: 0 }, { role: 'weapon_root', rotDeg: 0 }],
      ikGoals: [{ effector: 'l_foot', targetX: 0.23, targetY: 0.08, weight: 1, pinToGround: true }],
    },
    {
      time: 0.45,
      easingOut: 'sharpIn',
      bones: [{ role: 'pelvis', rotDeg: -8, tx: -10, ty: -12 }, { role: 'torso', rotDeg: 18 }, { role: 'l_upper_arm', rotDeg: -42 }, { role: 'weapon_root', rotDeg: -38 }],
      ikGoals: [{ effector: 'l_foot', targetX: 0.23, targetY: 0.08, weight: 1, pinToGround: true }],
    },
    {
      time: 0.65,
      easingOut: 'stepped',
      bones: [{ role: 'pelvis', rotDeg: 10, tx: 16, ty: 4 }, { role: 'torso', rotDeg: -22 }, { role: 'l_upper_arm', rotDeg: 58 }, { role: 'weapon_root', rotDeg: 70 }],
      ikGoals: [{ effector: 'l_foot', targetX: 0.3, targetY: 0.08, weight: 1, pinToGround: true }],
    },
    {
      time: 0.85,
      easingOut: 'easeOut',
      bones: [{ role: 'pelvis', rotDeg: 10, tx: 16, ty: 4 }, { role: 'torso', rotDeg: -22 }, { role: 'l_upper_arm', rotDeg: 58 }, { role: 'weapon_root', rotDeg: 70 }],
    },
    {
      time: 1.4,
      easingOut: 'linear',
      bones: [{ role: 'pelvis', rotDeg: 0, tx: 0, ty: 0 }, { role: 'torso', rotDeg: 0 }, { role: 'l_upper_arm', rotDeg: 0 }, { role: 'weapon_root', rotDeg: 0 }],
    },
  ],
  physics: [{ kind: 'weapon_tail', stiffnessScale: 0.75, dampingScale: 0.8, lagScale: 1.4, breezeAmp: 3, breezeFreq: 1.4 }],
  notes: ['测试文字生成'],
}, 'text', 'skill2_text_test');
const textAnim = compileMotionSpec(zhangRang.doc, zrRig, textSpec);
const textQa = runSaGameReadyGate(zhangRang.doc, zrRig, textAnim, { loop: false });
assert.equal(textQa.passed, true, `Text QA failed: ${JSON.stringify(textQa.findings)}`);
const mergedDoc = structuredClone(zhangRang.doc);
upsertAnimation(mergedDoc, variantAnim, true);
upsertAnimation(mergedDoc, idleAnim, true);
upsertAnimation(mergedDoc, retAnim1, true);
upsertAnimation(mergedDoc, textAnim, true);
const mergedBytes = writeSkel(mergedDoc);
const reRead = readSkel(mergedBytes);
assert.equal(reRead.animations.length, zhangRang.doc.animations.length + 4, 'Original 13 animations must all be preserved alongside 4 new ones');
console.log(`   Text QA score=${textQa.score} mergedAnims=${reRead.animations.length} (orig ${zhangRang.doc.animations.length} + 4)`);

console.log('7. Testing OpenAI Responses helpers...');
assert.equal(normalizeResponsesEndpoint('https://www.dmxapi.cn/v1'), 'https://www.dmxapi.cn/v1/responses');
assert.equal(normalizeResponsesEndpoint('https://example.com'), 'https://example.com/v1/responses');
const payload = buildResponsesPayload({
  model: 'gpt-6.3-astra',
  instructions: 'sys',
  prompt: 'hi',
  images: [{ dataUrl: 'data:image/png;base64,AA==', detail: 'high' }],
  schemaName: 'test_schema',
  jsonSchema: { type: 'object' },
});
assert.equal(payload.model, 'gpt-6.3-astra');
assert.equal(extractResponsesText({ output: [{ content: [{ type: 'output_text', text: '{"ok":true}' }] }] }), '{"ok":true}');
assert.deepEqual(parseJsonFromModelText('```json\n{"overallScore":90,"gameReady":true,"summary":"ok","issues":[],"patch":null}\n```'), { overallScore: 90, gameReady: true, summary: 'ok', issues: [], patch: null });
const rev = validateReviewReportPayload({ overallScore: 90, gameReady: true, summary: 'good', issues: [], patch: null });
assert.equal(rev.gameReady, true);

console.log('\nALL CORE SMOKE TESTS PASSED!');
