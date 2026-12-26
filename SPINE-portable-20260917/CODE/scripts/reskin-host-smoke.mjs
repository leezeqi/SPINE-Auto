#!/usr/bin/env node
// Task 6: the Host accepts `reskin-sheet` generation requests only in their fixed shape,
// only for models that can do it (reskinModelIssue), and the prompt carries no project style lock.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { compileWorkflowPrompt, RESKIN_SHEET_OPERATION_PROMPT, RESKIN_WEAPON_OPERATION_PROMPT, STYLE_LOCK_PROMPT, WORKFLOW_REFERENCE_RULE_VERSION } from '../src/modules/workflow-generation/prompts.ts';
import * as promptModule from '../src/modules/workflow-generation/prompts.ts';
import { createLocalWorkflowGenerationHost } from './host-modules/localWorkflowGenerationHost.mjs';
import { runTests } from './reskin-test-lib.mjs';

const sha = (bytes) => `sha256-${crypto.createHash('sha256').update(bytes).digest('hex')}`;
const png = (width, height, rgb) => {
  const rgba = new Uint8Array(width * height * 4);
  for (let index = 0; index < rgba.length; index += 4) rgba.set([...rgb, 255], index);
  return encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba });
};
const capabilities = { maxReferenceCount: 4, supportedSizes: ['1024x1024', '1536x1024', '1024x1536'], supportsAlpha: true, maxBatchCount: 1 };
const model = (remoteModelId) => ({ providerId: 'p', providerProfileId: 'pp', localModelId: 'm', remoteModelId, providerConfigRevision: 'r', manifestRevision: 'mr', operationProfileId: 'op', bindingId: 'b', requestCodecId: 'rc', resultCodecId: 'rr' });

function makeHost() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsk-'));
  const calls = { provider: 0 };
  const host = createLocalWorkflowGenerationHost({
    root, templateRoot: root,
    validateSelection: async () => capabilities,
    executeProvider: async (_session, input) => { calls.provider += 1; input.markProviderIssued(); return { bytes: png(1536, 1024, [200, 10, 200]) }; },
  });
  return { host, calls, root };
}
const dispatch = (host, method, pathname, body, searchParams = new URLSearchParams()) => host.dispatch({ method, pathname: `/api/local-workflow-generation${pathname}`, body, searchParams, sessionHash: 'offline-fixture-session' });

async function upload(host, projectId, name, sourceKind, roles, rgb) {
  const bytes = png(64, 64, rgb);
  const reference = { imageId: name, version: 'v1', sha256: sha(bytes), sourceKind, roles };
  const response = await dispatch(host, 'POST', '/references', { projectId, reference, base64: Buffer.from(bytes).toString('base64') });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

function reskinRequest({ projectId, references, remoteModelId = 'gpt-image-2', background = 'solid', outputKind = 'reskin-sheet', customFinalPrompt }) {
  const parameters = background === 'solid' ? { size: '1536x1024', background, backgroundColor: '#d921d9', quality: 'auto' } : { size: '1536x1024', background, quality: 'auto' };
  const base = { outputKind, references, userPrompt: '', ...(customFinalPrompt ? { customFinalPrompt } : {}), correctionPrompt: '', richness: 'standard', handheldScope: 'include', parameters, ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION };
  return {
    schemaVersion: 'workflow-generation-1', operationId: `reskin-op-${crypto.randomUUID()}`, projectId, outputKind, intent: 'new',
    userPrompt: '', ...(customFinalPrompt ? { customFinalPrompt } : {}), correctionPrompt: '', finalPrompt: compileWorkflowPrompt(base),
    styleLockPrompt: STYLE_LOCK_PROMPT, styleLockVersion: 'short-style-4.8.1', styleLockHash: sha(Buffer.from(STYLE_LOCK_PROMPT)), styleLockSent: false,
    splitRuleId: null, richness: 'standard', handheldScope: 'include', ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION, ruleHash: sha(Buffer.from('reskin')), promptLanguage: 'zh',
    model: model(remoteModelId), capabilities, parameters, references, parentImageId: null,
  };
}

async function references(host, projectId) {
  return [
    await upload(host, projectId, 'sheet', 'composed', ['reskin-parts-sheet'], [10, 200, 10]),
    await upload(host, projectId, 'lx', 'uploaded', ['reskin-target-character'], [180, 180, 180]),
    await upload(host, projectId, 'guide', 'composed', ['reskin-assembly-guide'], [40, 40, 200]),
  ];
}
const projectId = () => `reskin-${crypto.randomBytes(16).toString('hex')}`;
async function weaponReferences(host, projectId) {
  return [
    await upload(host, projectId, 'canvas', 'composed', ['reskin-weapon-canvas'], [10, 200, 10]),
    await upload(host, projectId, 'lx', 'uploaded', ['reskin-target-character'], [180, 180, 180]),
    await upload(host, projectId, 'guide', 'composed', ['reskin-assembly-guide'], [40, 40, 200]),
  ];
}

const ref = (role, sourceKind) => ({ roles: [role], artifactRef: 'x', sourceKind });
const R = {
  sheet: ref('reskin-parts-sheet', 'composed'), character: ref('reskin-target-character', 'uploaded'), guide: ref('reskin-assembly-guide', 'composed'),
  mannequin: ref('reskin-mannequin-guide', 'composed'),
  anchor: ref('reskin-style-anchor', 'composed'), canvas: ref('reskin-weapon-canvas', 'composed'), weapon: ref('reskin-target-weapon', 'uploaded'),
  companion: ref('reskin-target-companion', 'uploaded'),
  design: ref('reskin-design-sheet', 'generated'), pose: ref('reskin-pose-image', 'generated'), partReference: ref('reskin-part-reference', 'uploaded'),
};
/** Every reference set the Host accepts, by output kind. */
const ACCEPTED_SETS = [
  ['reskin-sheet', [R.sheet, R.character, R.guide]], ['reskin-sheet', [R.sheet, R.design, R.guide]], ['reskin-sheet', [R.sheet, R.design, R.guide, R.anchor]],
  ['reskin-sheet', [R.sheet, R.companion, R.guide]], ['reskin-sheet', [R.sheet, R.companion, R.guide, R.partReference]],
  ['reskin-sheet', [R.sheet, R.pose, R.companion]], ['reskin-sheet', [R.sheet, R.pose, R.companion, R.partReference]],
  ['reskin-sheet-free', [R.sheet, R.companion, R.guide]], ['reskin-sheet-free', [R.sheet, R.pose, R.companion]], ['reskin-sheet-free', [R.sheet, R.pose, R.companion, R.partReference]],
  ['reskin-weapon', [R.canvas, R.character, R.guide]], ['reskin-weapon', [R.canvas, R.weapon, R.character, R.guide]],
  ['reskin-weapon', [R.canvas, R.design, R.guide]], ['reskin-weapon', [R.canvas, R.weapon, R.design, R.guide]],
  ['reskin-design', [R.character]], ['reskin-design', [R.character, R.weapon]], ['reskin-design', [R.character, R.partReference]], ['reskin-design', [R.character, R.weapon, R.partReference]],
  ['reskin-pose', [R.guide, R.design]], ['reskin-pose', [R.guide, R.design, R.partReference]], ['reskin-pose', [R.guide, R.design, R.anchor]],
  ['reskin-pose', [R.guide, R.pose, R.design]], ['reskin-pose', [R.guide, R.pose, R.design, R.partReference]], ['reskin-pose', [R.guide, R.pose, R.design, R.anchor]],
  ['reskin-pose', [R.guide, R.companion]], ['reskin-pose', [R.guide, R.companion, R.partReference]], ['reskin-pose', [R.guide, R.companion, R.anchor]],
  ['reskin-pose', [R.guide, R.pose, R.companion]], ['reskin-pose', [R.guide, R.pose, R.companion, R.partReference]], ['reskin-pose', [R.guide, R.pose, R.companion, R.anchor]],
  ['reskin-pose-master', [R.mannequin, R.design]], ['reskin-pose-master', [R.mannequin, R.design, R.anchor]],
  ['reskin-pose-master', [R.mannequin, R.pose, R.design]], ['reskin-pose-master', [R.mannequin, R.pose, R.design, R.anchor]], ['reskin-pose-master', [R.mannequin, R.pose, R.design, R.partReference]],
  ['reskin-exploded', [R.character]], ['reskin-exploded', [R.character, R.partReference]], ['reskin-exploded', [R.design, R.weapon, R.partReference]],
  ['reskin-sheet', [R.sheet, R.pose, R.design]], ['reskin-sheet', [R.sheet, R.pose, R.design, R.anchor]], ['reskin-sheet', [R.sheet, R.pose, R.design, R.partReference]],
  ['reskin-sheet', [R.sheet, R.character, R.guide, R.partReference]], ['reskin-sheet', [R.sheet, R.design, R.guide, R.partReference]],
];
async function uploadAll(host, id) {
  return {
    sheet: await upload(host, id, 'sheet', 'composed', ['reskin-parts-sheet'], [10, 200, 10]),
    character: await upload(host, id, 'lx', 'uploaded', ['reskin-target-character'], [180, 180, 180]),
    characterComposed: await upload(host, id, 'lx-c', 'composed', ['reskin-target-character'], [181, 180, 180]),
    guide: await upload(host, id, 'guide', 'composed', ['reskin-assembly-guide'], [40, 40, 200]),
    mannequin: await upload(host, id, 'mannequin', 'composed', ['reskin-mannequin-guide'], [42, 42, 198]),
    anchor: await upload(host, id, 'anchor', 'composed', ['reskin-style-anchor'], [9, 9, 9]),
    canvas: await upload(host, id, 'canvas', 'composed', ['reskin-weapon-canvas'], [11, 200, 10]),
    weapon: await upload(host, id, 'brush', 'uploaded', ['reskin-target-weapon'], [90, 50, 30]),
    companion: await upload(host, id, 'mount', 'uploaded', ['reskin-target-companion'], [50, 90, 210]),
    companionComposed: await upload(host, id, 'mount-c', 'composed', ['reskin-target-companion'], [51, 90, 210]),
    design: await upload(host, id, 'design', 'generated', ['reskin-design-sheet'], [120, 60, 60]),
    designUploaded: await upload(host, id, 'design-up', 'uploaded', ['reskin-design-sheet'], [121, 60, 60]),
    pose: await upload(host, id, 'pose', 'generated', ['reskin-pose-image'], [60, 120, 60]),
    partReference: await upload(host, id, 'part', 'uploaded', ['reskin-part-reference'], [60, 60, 120]),
    partComposed: await upload(host, id, 'part-c', 'composed', ['reskin-part-reference'], [61, 60, 120]),
  };
}
const submitStatus = async (host, id, outputKind, references) => (await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references, outputKind }))).body;

await runTests({
  async chosenDetailIsPassedOnAndCheckedAgainstTheModel() {
    const detail = { ...capabilities, resolutions: ['1K', '2K'], qualities: ['auto', 'high'] };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsk-')), sent = []; let offered = detail;
    const host = createLocalWorkflowGenerationHost({ root, templateRoot: root, validateSelection: async () => offered, executeProvider: async (_session, input) => { sent.push(input.request.parameters); input.markProviderIssued(); return { bytes: png(2496, 1664, [200, 10, 200]) }; } });
    const submit = async (change) => { const id = projectId(), request = reskinRequest({ projectId: id, references: await references(host, id) }); return dispatch(host, 'POST', '/requests', { ...request, capabilities: offered, parameters: { ...request.parameters, ...change } }); };
    const accepted = await submit({ resolution: '2K', quality: 'high' });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    await new Promise((resolve) => setTimeout(resolve, 50)); await host.settle();
    assert.deepEqual([sent.length, sent[0].resolution, sent[0].quality, sent[0].size], [1, '2K', 'high', '1536x1024']);
    const done = await dispatch(host, 'GET', `/requests/${accepted.body.generationId}`, null, new URLSearchParams({ projectId: accepted.body.projectId }));
    assert.deepEqual([done.body.status, done.body.outputs[0].width, done.body.outputs[0].height], ['complete', 2496, 1664], 'a larger picture is received');
    for (const change of [{ resolution: '4K' }, { quality: 'max' }]) assert.equal((await submit(change)).body?.error?.code, 'WORKFLOW_DETAIL_UNSUPPORTED', JSON.stringify(change));
    for (const change of [{ resolution: '8K' }, { quality: 'best' }]) assert.equal((await submit(change)).body?.error?.code, 'WORKFLOW_PARAMETERS_UNSUPPORTED', JSON.stringify(change));
    // A model nothing is known about: only what was always asked for.
    offered = capabilities;
    assert.equal((await submit({})).status, 200);
    assert.equal((await submit({ resolution: '1K' })).body?.error?.code, 'WORKFLOW_DETAIL_UNSUPPORTED');
  },
  async designRequestAccepted() {
    const { host } = makeHost(); const id = projectId(); const u = await uploadAll(host, id);
    for (const references of [[u.character], [u.character, u.weapon], [u.character, u.partReference], [u.character, u.weapon, u.partReference]]) {
      const response = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references, outputKind: 'reskin-design' }));
      assert.equal(response.status, 200, JSON.stringify(response.body));
    }
  },
  async designRequestShapeEnforced() {
    const { host } = makeHost(); const id = projectId(); const u = await uploadAll(host, id);
    const cases = {
      order: [u.weapon, u.character], sourceKind: [u.characterComposed], three: [u.character, u.weapon, u.guide],
      sheetInDesign: [u.sheet, u.character], partBeforeWeapon: [u.character, u.partReference, u.weapon], partComposed: [u.character, u.partComposed],
    };
    for (const [name, references] of Object.entries(cases)) assert.equal((await submitStatus(host, id, 'reskin-design', references))?.error?.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID', name);
  },
  async sheetRequestAcceptsDesignSheet() {
    const { host } = makeHost(); const id = projectId(); const u = await uploadAll(host, id);
    for (const references of [[u.sheet, u.design, u.guide], [u.sheet, u.design, u.guide, u.anchor]]) {
      const response = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references }));
      assert.equal(response.status, 200, JSON.stringify(response.body));
    }
    assert.equal((await submitStatus(host, id, 'reskin-sheet', [u.sheet, u.designUploaded, u.guide]))?.error?.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID', 'design sheet must be generated');
  },
  async weaponRequestReferenceSets() {
    const { host } = makeHost(); const id = projectId(); const u = await uploadAll(host, id);
    for (const references of [[u.canvas, u.character, u.guide], [u.canvas, u.weapon, u.character, u.guide], [u.canvas, u.design, u.guide], [u.canvas, u.weapon, u.design, u.guide]]) {
      const response = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references, outputKind: 'reskin-weapon' }));
      assert.equal(response.status, 200, JSON.stringify(response.body));
    }
    const rejected = { both: [u.canvas, u.character, u.design, u.guide], noCharacter: [u.canvas, u.guide], weaponOnly: [u.canvas, u.weapon, u.guide] };
    for (const [name, references] of Object.entries(rejected)) assert.equal((await submitStatus(host, id, 'reskin-weapon', references))?.error?.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID', name);
    const five = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references: [u.canvas, u.weapon, u.character, u.guide, u.anchor], outputKind: 'reskin-weapon' }));
    assert.notEqual(five.status, 200, 'five references refused');
  },
  reskinPromptsNameOnlyImagesThatExist() {
    for (const [outputKind, references] of ACCEPTED_SETS) {
      const prompt = reskinRequest({ projectId: projectId(), outputKind, references }).finalPrompt;
      const label = `${outputKind} [${references.map((r) => r.roles[0]).join(', ')}]`;
      for (const match of prompt.matchAll(/图(\d+)/gu)) {
        const idx = Number(match[1]);
        assert.ok(idx >= 1 && idx <= references.length, `${label}: names out-of-range 图${match[1]}`);
      }
      for (const match of prompt.matchAll(/Image (\d+)/gu)) {
        const idx = Number(match[1]);
        assert.ok(idx >= 1 && idx <= references.length, `${label}: names out-of-range Image ${match[1]}`);
      }
      if (references.includes(R.design)) assert.ok(/设定图/u.test(prompt), `${label}: mentions the design sheet`);
      if (references.includes(R.weapon)) assert.ok(/武器参考图/u.test(prompt), `${label}: mentions the weapon image`);
      if (references.includes(R.companion)) assert.ok(/坐骑\/魂体参考图/u.test(prompt), `${label}: mentions the companion reference image`);
      if (references.includes(R.pose)) assert.ok(/同姿势/u.test(prompt), `${label}: mentions the pose image`);
      if (references.includes(R.partReference)) assert.ok(/参考图/u.test(prompt), `${label}: mentions the user's reference picture`);
    }
  },
  weaponPictureIsTheOnlyWeaponSource() {
    for (const references of [[R.canvas, R.weapon, R.character, R.guide], [R.canvas, R.weapon, R.design, R.guide]]) {
      const prompt = reskinRequest({ projectId: projectId(), outputKind: 'reskin-weapon', references }).finalPrompt;
      const third = prompt.slice(prompt.indexOf('图3：'), prompt.indexOf('图4：'));
      const label = references[2].roles[0];
      assert.equal(/从中提取角色手持武器|右侧单独绘制的物体即为武器/u.test(third), false, `${label}: still offered as a weapon source: ${third}`);
      assert.ok(/不要从中提取任何武器造型或武器信息/u.test(third), `${label}: says to take nothing about the weapon`);
    }
  },
  async poseRequestShape() {
    const { host } = makeHost(); const id = projectId(); const u = await uploadAll(host, id);
    for (const references of [
      [u.guide, u.design], [u.guide, u.design, u.partReference], [u.guide, u.design, u.anchor],
      [u.guide, u.pose, u.design], [u.guide, u.pose, u.design, u.partReference], [u.guide, u.pose, u.design, u.anchor],
    ]) {
      const accepted = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references, outputKind: 'reskin-pose' }));
      assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    }
    for (const references of [
      [u.mannequin, u.design], [u.mannequin, u.design, u.anchor],
      [u.mannequin, u.pose, u.design], [u.mannequin, u.pose, u.design, u.anchor], [u.mannequin, u.pose, u.design, u.partReference],
    ]) {
      const accepted = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references, outputKind: 'reskin-pose-master' }));
      assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    }
    const rejected = {
      order: [u.design, u.guide], uploadedCharacter: [u.guide, u.character], guideOnly: [u.guide],
      characterFirst: [u.guide, u.character, u.design], usersPictureToo: [u.guide, u.design, u.character],
      partComposed: [u.guide, u.design, u.partComposed], partBeforeDesign: [u.guide, u.partReference, u.design],
      poseAfterDesign: [u.guide, u.design, u.pose], fiveRefs: [u.guide, u.pose, u.design, u.partReference, u.anchor],
    };
    for (const [name, references] of Object.entries(rejected)) assert.equal((await submitStatus(host, id, 'reskin-pose', references))?.error?.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID', name);
  },
  async explodedRequestAcceptsReference() {
    const { host } = makeHost(); const id = projectId(); const u = await uploadAll(host, id);
    for (const references of [[u.character, u.partReference], [u.design, u.partReference], [u.design, u.weapon, u.partReference]]) {
      const accepted = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references, outputKind: 'reskin-exploded' }));
      assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    }
    assert.equal((await submitStatus(host, id, 'reskin-exploded', [u.design, u.partComposed]))?.error?.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID', 'part reference must be uploaded');
    assert.equal((await submitStatus(host, id, 'reskin-exploded', [u.design, u.partReference, u.weapon]))?.error?.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID', 'weapon precedes adjustment reference');
  },
  async sheetShapesWithPoseAndPartReference() {
    const { host } = makeHost(); const id = projectId(); const u = await uploadAll(host, id);
    for (const references of [[u.sheet, u.pose, u.design], [u.sheet, u.pose, u.design, u.anchor], [u.sheet, u.pose, u.design, u.partReference], [u.sheet, u.character, u.guide, u.partReference], [u.sheet, u.design, u.guide, u.partReference]]) {
      const response = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references }));
      assert.equal(response.status, 200, JSON.stringify(response.body));
    }
    const rejected = {
      poseWithGuide: [u.sheet, u.pose, u.design, u.guide], poseWithoutDesign: [u.sheet, u.pose, u.character], poseAlone: [u.sheet, u.pose],
      partBeforeGuide: [u.sheet, u.character, u.partReference, u.guide], partComposed: [u.sheet, u.character, u.guide, u.partComposed],
    };
    for (const [name, references] of Object.entries(rejected)) assert.equal((await submitStatus(host, id, 'reskin-sheet', references))?.error?.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID', name);
    assert.equal((await submitStatus(host, id, 'reskin-weapon', [u.canvas, u.pose, u.guide]))?.error?.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID', 'a weapon request takes no pose image');
  },
  headPieceKeepsNoTemplateFace() {
    for (const references of ACCEPTED_SETS.filter(([kind]) => kind === 'reskin-sheet').map(([, refs]) => refs)) {
      const prompt = reskinRequest({ projectId: projectId(), references }).finalPrompt;
      assert.ok(/头部部件/u.test(prompt) && /脸型、眼睛、眉毛、鼻子、嘴巴、表情/u.test(prompt), 'the facial features are named');
      assert.ok(/若仍是旧模板人脸则彻底替换，绝不保留旧脸|绝不保留图1原有的旧人脸或旧发型/u.test(prompt), 'the template face is not kept');
      if (references.includes(R.pose)) assert.ok(/任何一块部件都不得保留旧模板服装/u.test(prompt), 'hidden pieces change too');
      assert.ok(/自身的完整外轮廓/u.test(prompt) && /不带脖子、衣领或肩膀/u.test(prompt), 'the head takes the new hairstyle, and nothing but the head');
    }
  },
  poseRequestIsTheOneThatWorked() {
    // Faceless Q-chibi pure-clay template pose guide + design sheet pairing: locks head tilt & 3/4 facing
    // while removing 100% of template facial features/textures and forbidding template armor/body retention.
    const prompt = reskinRequest({ projectId: projectId(), outputKind: 'reskin-pose', references: [R.guide, R.design] }).finalPrompt;
    const normalized = prompt.replace(/#[0-9a-f]{6} 背景。$/u, '#21d9d9 背景。');
    for (const required of [
      '【参考图说明】',
      '图1：去掉武器且已转为无彩色灰阶素描的模板姿态底图（头部已替换为Q版无五官雕塑假人头，用3/4面部十字线与鼻楔标示头部朝向，躯干、手臂、手掌手指与双脚完整保留灰阶结构）：严格复制其站姿动作、肩宽、手臂手腕与双手屈指/握持手势、躯干3/4朝向、头部偏转与视线方向、双脚落位及画面大小；严禁把假人头球体、十字线、灰阶底色或旧模板衣纹花纹画进成图，全身服装、长相、配色与材质必须100%重绘为图2目标角色唯一完整人物。',
      '图2：已确认的目标角色三视图设定图：绘制该角色本人，完整保留其脸型、眼睛（含眼白与瞳孔比例及眼袋阴影）、眉形、鼻部画法、嘴巴、面部表情、发型发色、肤色、手型与手指样式、鞋靴及全身服装',
      '【参考优先级】',
      '图1仅对站姿动作、头部偏转朝向、画面大小与落位具有最高权威（不提供任何五官长相或旧服饰花纹）；三视图设定图（图2）对角色身份、表情与全身外观具有最高权威',
      '还原设定图角色神情，绝不照搬图1的任何长相或表情',
      '1–2 条完整连续的主飘带',
      '不画任何武器、手持物、佩剑或刀鞘/剑鞘',
      '绝不保留模板角色的任何长相、表情、服装、盔甲、肩甲、身体像素或手型，画面中只绘制唯一一个完整连贯的目标角色（严禁双层肩膀、多余手臂或旧模板身体覆盖残留）',
      '统一使用均匀纯色 #21d9d9 背景。',
    ]) {
      assert.ok(normalized.includes(required), `missing pose clause: ${required}`);
    }

    // Local-edit pose redraw (`[guide, pose, design]`) locks unedited areas to `图2` (`待局部修改的当前同姿势基线图`).
    const editPrompt = reskinRequest({ projectId: projectId(), outputKind: 'reskin-pose', references: [R.guide, R.pose, R.design] }).finalPrompt;
    assert.ok(editPrompt.includes('图2：待局部修改的当前同姿势基线图'));
    assert.ok(editPrompt.includes('其余已画对的面部五官'));
  },
  promptsStayWithinEveryModelsLimit() {
    // RESKIN_NEEDS promises the models no more than this, with the user's 500 characters and a 300-character change note on top.
    for (const [outputKind, references] of ACCEPTED_SETS) {
      const { finalPrompt } = reskinRequest({ projectId: projectId(), outputKind, references });
      assert.ok(finalPrompt.length + 800 <= 4000, `${outputKind} ${references.map((entry) => entry.roles[0])}: ${finalPrompt.length}`);
    }
  },
  posePromptCopiesPoseNotLooks() {
    const prompt = reskinRequest({ projectId: projectId(), outputKind: 'reskin-pose', references: [R.guide, R.design] }).finalPrompt;
    assert.ok(/完全相同姿势与位置/u.test(prompt) && /相同的大小与落位/u.test(prompt), 'pose and framing are copied');
    assert.ok(/绝不保留模板角色的任何长相、表情、服装、盔甲、肩甲、身体像素或手型/u.test(prompt), 'looks and template outfit are not kept');
    assert.ok(/不画任何武器/u.test(prompt), 'the hand stays empty: the weapon has its own request and would hide the costume outline');
    assert.equal(prompt.includes(STYLE_LOCK_PROMPT), false, 'no project style lock');
    assert.ok(prompt.endsWith('统一使用均匀纯色 #d921d9 背景。'), prompt.slice(-60));
  },
  designPromptAsksForViewsAndObject() {
    const withoutWeapon = reskinRequest({ projectId: projectId(), outputKind: 'reskin-design', references: [R.character] }).finalPrompt;
    assert.ok(promptModule.RESKIN_DESIGN_OPERATION_PROMPT && withoutWeapon.includes(promptModule.RESKIN_DESIGN_OPERATION_PROMPT), 'design operation prompt present');
    for (const word of ['正面', '侧面', '背面', '空手状态', '不要绘制任何武器']) assert.ok(withoutWeapon.includes(word), word);
    assert.equal(withoutWeapon.includes('画面右侧四分之一'), false, 'no standalone weapon panel without a weapon reference');
    assert.equal(withoutWeapon.includes(STYLE_LOCK_PROMPT), false, 'no project style lock');
    assert.ok(withoutWeapon.endsWith('统一使用均匀纯色 #d921d9 背景。'), withoutWeapon.slice(-60));
    const withWeapon = reskinRequest({ projectId: projectId(), outputKind: 'reskin-design', references: [R.character, R.weapon] }).finalPrompt;
    for (const word of ['正面', '侧面', '背面', '画面右侧四分之一', '单独放大完整绘制', '图2']) assert.ok(withWeapon.includes(word), word);
    assert.equal(withWeapon.includes('不要绘制任何武器'), false, 'weapon panel included when weapon reference is provided');
  },
  async testValidRequestCompletes() {
    const { host, calls } = makeHost();
    const id = projectId();
    const request = reskinRequest({ projectId: id, references: await references(host, id) });
    const submitted = await dispatch(host, 'POST', '/requests', request);
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    await new Promise((resolve) => setImmediate(resolve)); await host.settle();
    const record = await dispatch(host, 'GET', `/requests/${request.operationId}`, undefined, new URLSearchParams({ projectId: id }));
    assert.equal(record.body.status, 'complete', record.body.errorCode);
    assert.equal(record.body.outputs.length, 1);
    assert.equal(calls.provider, 1);
  },
  testPromptShape() {
    const prompt = reskinRequest({ projectId: projectId(), references: [
      { roles: ['reskin-parts-sheet'], artifactRef: 'x', sourceKind: 'composed' },
      { roles: ['reskin-target-character'], artifactRef: 'y', sourceKind: 'uploaded' },
      { roles: ['reskin-assembly-guide'], artifactRef: 'z', sourceKind: 'composed' },
    ] }).finalPrompt;
    assert.equal(prompt.includes(STYLE_LOCK_PROMPT), false, 'no project style lock');
    assert.ok(prompt.includes(RESKIN_SHEET_OPERATION_PROMPT), 'operation prompt present');
    const first = prompt.indexOf('图1：'), second = prompt.indexOf('图2：'), third = prompt.indexOf('图3：');
    assert.ok(first >= 0 && second > first && third > second, 'images described in order');
    assert.ok(prompt.includes('统一使用均匀纯色 #d921d9 背景。'));
  },
  async testNonGptImageModelRejected() {
    const { host, calls } = makeHost();
    const id = projectId();
    const response = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references: await references(host, id), remoteModelId: 'flux-pro' }));
    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'WORKFLOW_RESKIN_MODEL_UNSUPPORTED');
    assert.equal(calls.provider, 0);
  },
  async testOtherModelFamiliesAccepted() {
    for (const [remoteModelId, accepted] of [['gemini-nano-banana-2.1', true], ['doubao-seedream-5-5-261028', true], ['gpt-image-2.6-sunburst', true], ['qwen-image-3.0-pro', false], ['z-image-turbo', false]]) {
      const { host } = makeHost();
      const id = projectId();
      const response = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references: await references(host, id), remoteModelId }));
      assert.equal(response.body?.error?.code ?? 'accepted', accepted ? 'accepted' : 'WORKFLOW_RESKIN_MODEL_UNSUPPORTED', remoteModelId);
    }
  },
  async testWhiteBackgroundRejected() {
    const { host } = makeHost();
    const id = projectId();
    const response = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references: await references(host, id), background: 'white' }));
    assert.equal(response.body.error.code, 'WORKFLOW_RESKIN_PARAMETERS_INVALID');
  },
  async testSwappedReferencesRejected() {
    const { host } = makeHost();
    const id = projectId();
    const [sheet, target, guide] = await references(host, id);
    const response = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references: [target, sheet, guide] }));
    assert.equal(response.body.error.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID');
  },
  async weaponRequestAccepted() {
    const { host, calls } = makeHost();
    const id = projectId();
    const request = reskinRequest({ projectId: id, references: await weaponReferences(host, id), outputKind: 'reskin-weapon' });
    const submitted = await dispatch(host, 'POST', '/requests', request);
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    await new Promise((resolve) => setImmediate(resolve)); await host.settle();
    const record = await dispatch(host, 'GET', `/requests/${request.operationId}`, undefined, new URLSearchParams({ projectId: id }));
    assert.equal(record.body.status, 'complete', record.body.errorCode);
    assert.equal(calls.provider, 1);
  },
  async weaponRequestShapeEnforced() {
    const { host } = makeHost();
    const id = projectId();
    const [canvas, target, guide] = await weaponReferences(host, id);
    const anchor = await upload(host, id, 'anchor', 'composed', ['reskin-style-anchor'], [9, 9, 9]);
    const uploadedCanvas = await upload(host, id, 'canvas-up', 'uploaded', ['reskin-weapon-canvas'], [1, 2, 3]);
    const [sheet] = await references(host, id);
    const cases = {
      order: reskinRequest({ projectId: id, references: [target, canvas, guide], outputKind: 'reskin-weapon' }),
      sourceKind: reskinRequest({ projectId: id, references: [uploadedCanvas, target, guide], outputKind: 'reskin-weapon' }),
      tooFew: reskinRequest({ projectId: id, references: [canvas, target], outputKind: 'reskin-weapon' }),
      tooMany: reskinRequest({ projectId: id, references: [canvas, target, guide, anchor], outputKind: 'reskin-weapon' }),
      canvasInSheetRequest: reskinRequest({ projectId: id, references: [canvas, target, guide] }),
      sheetInWeaponRequest: reskinRequest({ projectId: id, references: [sheet, target, guide], outputKind: 'reskin-weapon' }),
    };
    for (const [name, request] of Object.entries(cases)) {
      const response = await dispatch(host, 'POST', '/requests', request);
      assert.equal(response.body?.error?.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID', name);
    }
  },
  async weaponRequestNeedsGptImage2() {
    const { host, calls } = makeHost();
    const id = projectId();
    const response = await dispatch(host, 'POST', '/requests', reskinRequest({ projectId: id, references: await weaponReferences(host, id), outputKind: 'reskin-weapon', remoteModelId: 'flux-pro' }));
    assert.equal(response.body.error.code, 'WORKFLOW_RESKIN_MODEL_UNSUPPORTED');
    assert.equal(calls.provider, 0);
  },
  weaponPromptDescribesEmptyCanvas() {
    const prompt = reskinRequest({ projectId: projectId(), outputKind: 'reskin-weapon', references: [
      { roles: ['reskin-weapon-canvas'], artifactRef: 'x', sourceKind: 'composed' },
      { roles: ['reskin-target-character'], artifactRef: 'y', sourceKind: 'uploaded' },
      { roles: ['reskin-assembly-guide'], artifactRef: 'z', sourceKind: 'composed' },
    ] }).finalPrompt;
    // The canvas holds no weapon, only a grip ring and a line; the weapon in the guide is the old one.
    assert.ok(/空白定位画布/u.test(prompt) && /圆环/u.test(prompt) && /直线/u.test(prompt), 'canvas described as an empty canvas with a ring and a line');
    assert.ok(/旧武器/u.test(prompt), 'the guide/rules warn against the old weapon');
    assert.equal(/原地重绘/u.test(prompt), false, 'no in-place replacement of a weapon on the canvas');
  },
  weaponPromptHasNoStyleLock() {
    const prompt = reskinRequest({ projectId: projectId(), outputKind: 'reskin-weapon', references: [
      { roles: ['reskin-weapon-canvas'], artifactRef: 'x', sourceKind: 'composed' },
      { roles: ['reskin-target-character'], artifactRef: 'y', sourceKind: 'uploaded' },
      { roles: ['reskin-assembly-guide'], artifactRef: 'z', sourceKind: 'composed' },
    ] }).finalPrompt;
    assert.ok(prompt.includes(RESKIN_WEAPON_OPERATION_PROMPT), 'weapon operation prompt present');
    assert.equal(prompt.includes(STYLE_LOCK_PROMPT), false, 'no project style lock');
    assert.equal(prompt.includes(RESKIN_SHEET_OPERATION_PROMPT), false, 'not the sheet prompt');
    assert.ok(prompt.endsWith('统一使用均匀纯色 #d921d9 背景。'), prompt.slice(-60));
  },
  async customFinalPromptAcceptedByHostAndDeliveredVerbatim() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsk-custom-'));
    const delivered = [];
    const host = createLocalWorkflowGenerationHost({
      root,
      templateRoot: root,
      validateSelection: async () => capabilities,
      executeProvider: async (_session, input) => {
        delivered.push(input.request.finalPrompt);
        input.markProviderIssued();
        return { bytes: png(1536, 1024, [200, 10, 200]) };
      },
    });
    const id = projectId();
    const refs = await references(host, id);
    const customEdited = '【参考图说明】\n图1：部件底图。\n\n【绘制要求】\n用户发送前手动修改的中文提示词：铠甲全部改为玄铁黑金配色。\n\n【背景要求】\n统一使用均匀纯色 #22cc44 背景。';
    const request = reskinRequest({ projectId: id, references: refs, customFinalPrompt: customEdited });
    assert.ok(request.finalPrompt.includes('用户发送前手动修改的中文提示词：铠甲全部改为玄铁黑金配色。'));
    assert.ok(request.finalPrompt.endsWith('统一使用均匀纯色 #d921d9 背景。'), 'background hex synced to parameters.backgroundColor');
    const submitted = await dispatch(host, 'POST', '/requests', request);
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    await new Promise((resolve) => setImmediate(resolve));
    await host.settle();
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0], request.finalPrompt);

    // Tampered finalPrompt that mismatches customFinalPrompt is still rejected with WORKFLOW_PROMPT_MISMATCH.
    const tampered = { ...reskinRequest({ projectId: id, references: refs, customFinalPrompt: customEdited }), finalPrompt: '被篡改的不一致提示词' };
    const rejected = await dispatch(host, 'POST', '/requests', tampered);
    assert.equal(rejected.body?.error?.code, 'WORKFLOW_PROMPT_MISMATCH');
  },
  async testReskinRolesOnlyInReskinRequests() {
    const { host } = makeHost();
    const id = projectId();
    const [sheet] = await references(host, id);
    const request = { ...reskinRequest({ projectId: id, references: [sheet] }), outputKind: 'character' };
    request.finalPrompt = compileWorkflowPrompt({ ...request, ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION });
    const response = await dispatch(host, 'POST', '/requests', request);
    assert.equal(response.body.error.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID');
  },
  async reskinStylePromptValidatedAndDeliveredByHost() {
    const { host } = makeHost();
    const id = projectId();
    const u = await uploadAll(host, id);
    const styleText = '2D手绘暗黑国风硬边漫画4头身Q版：粗黑外轮廓墨线，硬朗折角几何切面，硬边赛璐璐重墨明暗，中低饱和高反差；严禁细线、柔滑渐变与萌系幼态圆脸。';
    const base = reskinRequest({ projectId: id, outputKind: 'reskin-pose', references: [u.guide, u.design, u.anchor] });
    const withStyle = {
      ...base,
      reskinStylePrompt: styleText,
      finalPrompt: compileWorkflowPrompt({ ...base, reskinStylePrompt: styleText }),
    };
    assert.ok(withStyle.finalPrompt.includes(`【画风与比例锁定】\n${styleText}`));
    assert.ok(withStyle.finalPrompt.length + 800 <= 4000);
    const accepted = await dispatch(host, 'POST', '/requests', withStyle);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));

    const mismatched = { ...withStyle, operationId: `op-${crypto.randomUUID()}`, finalPrompt: base.finalPrompt };
    const rejected = await dispatch(host, 'POST', '/requests', mismatched);
    assert.equal(rejected.body?.error?.code, 'WORKFLOW_PROMPT_MISMATCH');
  },
  async companionReferenceAcceptedAndEnforced() {
    const { host } = makeHost();
    const id = projectId();
    const u = await uploadAll(host, id);
    const valid = [
      ['reskin-pose', [u.guide, u.companion]],
      ['reskin-pose', [u.guide, u.companion, u.partReference]],
      ['reskin-pose', [u.guide, u.companion, u.anchor]],
      ['reskin-pose', [u.guide, u.pose, u.companion]],
      ['reskin-pose', [u.guide, u.pose, u.companion, u.partReference]],
      ['reskin-sheet', [u.sheet, u.companion, u.guide]],
      ['reskin-sheet', [u.sheet, u.companion, u.guide, u.partReference]],
      ['reskin-sheet', [u.sheet, u.pose, u.companion]],
      ['reskin-sheet', [u.sheet, u.pose, u.companion, u.partReference]],
      ['reskin-sheet-free', [u.sheet, u.companion, u.guide]],
      ['reskin-sheet-free', [u.sheet, u.pose, u.companion]],
      ['reskin-sheet-free', [u.sheet, u.pose, u.companion, u.partReference]],
    ];
    for (const [outputKind, refs] of valid) {
      const req = reskinRequest({ projectId: id, references: refs, outputKind });
      assert.equal(req.finalPrompt.includes('图0'), false, `${outputKind} must never emit 图0`);
      assert.ok(req.finalPrompt.includes('坐骑/魂体参考图'), `${outputKind} prompt must describe companion reference`);
      const res = await dispatch(host, 'POST', '/requests', req);
      assert.equal(res.status, 200, `${outputKind} rejected: ${JSON.stringify(res.body)}`);
    }
    const invalid = [
      ['poseComposed', 'reskin-pose', [u.guide, u.companionComposed]],
      ['sheetComposed', 'reskin-sheet', [u.sheet, u.companionComposed, u.guide]],
      ['sheetFreeComposed', 'reskin-sheet-free', [u.sheet, u.pose, u.companionComposed]],
      ['poseWrongOrder', 'reskin-pose', [u.companion, u.guide]],
      ['poseBothDesignAndCompanion', 'reskin-pose', [u.guide, u.design, u.companion]],
      ['sheetWrongOrder', 'reskin-sheet', [u.sheet, u.companion, u.pose]],
      ['designWithCompanion', 'reskin-design', [u.character, u.companion]],
      ['weaponWithCompanion', 'reskin-weapon', [u.canvas, u.companion, u.guide]],
    ];
    for (const [name, outputKind, refs] of invalid) {
      const res = await submitStatus(host, id, outputKind, refs);
      assert.equal(res?.error?.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID', name);
    }
  },
});
