#!/usr/bin/env node
// Smoke tests for free-shape reskin mode ('reskin-sheet-free') and standalone exploded sheets ('reskin-exploded').
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import module from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync } from '../.toolchain/npm-workspace/node_modules/fflate/esm/index.mjs';
import { encodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { canWiden, isCoreAnatomy, isExtremityForOutsideGrowth, isFreeShapeCandidate, isHead, isJointAnchor } from '../src/modules/reskin/core/bodyParts.ts';
import {
  adaptiveFreePlacement, canApplyAbsentMask, cutFreePart, extractExplodedSheet, fakeExplodedSheet, fakeRepaintFreeSheet,
  FREE_CLOTH_MAX_ROOM, FREE_GUIDE_DISTANCE, FREE_SHEET_MAX_COUNT, freePlacement, freeSheetSlotNote, planExplodedRequest, renderFreePlaceholder, renderFreePoseSlot,
} from '../src/modules/reskin/core/freePart.ts';
import {
  classifyFreeCutoutEdges, dropMaskSpecks, extractFreePartsFromPose, FREE_OUTSIDE_REACH_SHARE, limitFreeOutside,
  pruneFreePoseCutout, retreatCutEdges, shouldRejectCutoutEdges,
} from '../src/modules/reskin/core/growth.ts';
import { channelDistance, createImage, parseHexColor } from '../src/modules/reskin/core/image.ts';
import { KEY_NEAR } from '../src/modules/reskin/core/keying.ts';
import { cutRequest, prepareReskin, sheetSizes } from '../src/modules/reskin/core/pipeline.ts';
import { assessSheet } from '../src/modules/reskin/core/recover.ts';
import { resumePlan } from '../src/modules/reskin/core/revisions.ts';
import { decomposePoseToTemplateParts } from '../src/modules/reskin/core/poseDecompose.ts';
import { FREE_MAX_SLOTS_PER_SHEET, FREE_MIN_SCALE, FREE_MIN_SHORT_SIDE, planSheets, renderSheet } from '../src/modules/reskin/core/sheet.ts';
import { auditTemplateParts, buildSlotLabels, drawSlotLabel, LABEL_BAND_PX, slotLabelOf } from '../src/modules/reskin/core/slotLabels.ts';
import { estimateFirstGenerationSheets, firstGenerationRequests, firstGenerationSkippedWeapons, freePartsPreviewMap, reshapedWeaponOf } from '../src/modules/reskin/requestPlan.ts';
import { compileWorkflowPrompt, STYLE_LOCK_PROMPT, WORKFLOW_REFERENCE_RULE_VERSION } from '../src/modules/workflow-generation/prompts.ts';
import { reskinRolePosition } from '../src/modules/workflow-generation/reskinReferenceShapes.ts';
import { createLocalWorkflowGenerationHost } from './host-modules/localWorkflowGenerationHost.mjs';
import { listDistTemplateIds, loadDistTemplate, makeImage, runTests } from './reskin-test-lib.mjs';
import { extractOriginalPart } from '../src/modules/reskin/core/atlasPage.ts';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { weaponSlots } from '../src/modules/reskin/core/weaponSkeleton.ts';
import { partUses } from '../src/modules/reskin/core/widenSkeleton.ts';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import { renderIdle } from './reskin-pose-render.mjs';

const fflateUrl = pathToFileURL(path.resolve(import.meta.dirname, '../.toolchain/npm-workspace/node_modules/fflate/esm/index.mjs')).href;
module.registerHooks({ resolve(specifier, context, next) { return specifier === 'fflate' ? { url: fflateUrl, shortCircuit: true } : next(specifier, context); } });
const { buildReskinZip } = await import('../src/modules/reskin/package.ts');

const sha = (bytes) => `sha256-${crypto.createHash('sha256').update(bytes).digest('hex')}`;
const png = (width, height, rgb) => {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([...rgb, 255], i);
  return encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba });
};
const capabilities = { maxReferenceCount: 4, supportedSizes: ['1024x1024', '1536x1024', '1024x1536'], supportsAlpha: true, maxBatchCount: 1 };
const model = { providerId: 'p', providerProfileId: 'pp', localModelId: 'm', remoteModelId: 'gpt-image-2', providerConfigRevision: 'r', manifestRevision: 'mr', operationProfileId: 'op', bindingId: 'b', requestCodecId: 'rc', resultCodecId: 'rr' };
const projectId = () => `reskin-${crypto.randomBytes(16).toString('hex')}`;
const dispatch = (host, method, pathname, body, searchParams = new URLSearchParams()) => host.dispatch({ method, pathname: `/api/local-workflow-generation${pathname}`, body, searchParams, sessionHash: 'offline-fixture-session' });

function makeHost() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsk-free-'));
  const host = createLocalWorkflowGenerationHost({
    root, templateRoot: root,
    validateSelection: async () => capabilities,
    executeProvider: async (_session, input) => { input.markProviderIssued(); return { bytes: png(1536, 1024, [200, 10, 200]) }; },
  });
  return host;
}

async function upload(host, id, name, sourceKind, roles, rgb) {
  const bytes = png(64, 64, rgb);
  const reference = { imageId: name, version: 'v1', sha256: sha(bytes), sourceKind, roles };
  const response = await dispatch(host, 'POST', '/references', { projectId: id, reference, base64: Buffer.from(bytes).toString('base64') });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

function requestFor(id, outputKind, references, backgroundColor = '#21d9d9') {
  const parameters = { size: '1536x1024', background: 'solid', backgroundColor, quality: 'auto' };
  const base = { outputKind, references, userPrompt: '', correctionPrompt: '', richness: 'standard', handheldScope: 'include', parameters, ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION };
  return {
    schemaVersion: 'workflow-generation-1', operationId: `reskin-free-${crypto.randomUUID()}`, projectId: id, outputKind, intent: 'new',
    userPrompt: '', correctionPrompt: '', finalPrompt: compileWorkflowPrompt(base),
    styleLockPrompt: STYLE_LOCK_PROMPT, styleLockVersion: 'short-style-4.8.1', styleLockHash: sha(Buffer.from(STYLE_LOCK_PROMPT)), styleLockSent: false,
    splitRuleId: null, richness: 'standard', handheldScope: 'include', ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION, ruleHash: sha(Buffer.from('reskin')), promptLanguage: 'en',
    model, capabilities, parameters, references, parentImageId: null,
  };
}

function paintedBox(width, height, rgba) {
  const img = createImage(width, height);
  for (let y = 10; y < height - 10; y += 1) for (let x = 10; x < width - 10; x += 1) img.rgba.set(rgba, (y * width + x) * 4);
  return img;
}

await runTests({
  partClassificationSeparatesFreeAndAnchors() {
    assert.equal(isHead('205张让', 'tou'), true);
    assert.equal(isJointAnchor('205张让', 'tou'), false);
    assert.equal(isFreeShapeCandidate('205张让', 'tou'), false);
    // Hands and feet stay locked in template mode (canWiden=false, isJointAnchor=true) but open up in free-shape mode.
    assert.equal(isJointAnchor('205张让', 'yshou'), true);
    assert.equal(canWiden('205张让', 'yshou'), false);
    assert.equal(isFreeShapeCandidate('205张让', 'yshou'), true);
    assert.equal(isJointAnchor('205张让', 'youjiao'), true);
    assert.equal(canWiden('205张让', 'youjiao'), false);
    assert.equal(isFreeShapeCandidate('205张让', 'youjiao'), true);
    // Ornaments and garments open up in free-shape mode.
    assert.equal(isFreeShapeCandidate('205张让', 'fa2'), true);
    assert.equal(isFreeShapeCandidate('205张让', 'yifu'), true);
    // Custom templates respect explicit kinds map: body/ornament/limb open in free mode, head/weapon/effect stay excluded.
    const custom = { templateId: 'custom:demo', custom: { faces: 'right', kinds: { body_top: 'body', hair_orn: 'ornament', hand_l: 'limb', head_main: 'head', sword: 'weapon' } } };
    assert.equal(isFreeShapeCandidate(custom, 'body_top'), true);
    assert.equal(isFreeShapeCandidate(custom, 'hair_orn'), true);
    assert.equal(isFreeShapeCandidate(custom, 'hand_l'), true);
    assert.equal(canWiden(custom, 'hand_l'), false);
    assert.equal(isJointAnchor(custom, 'hand_l'), true);
    assert.equal(isFreeShapeCandidate(custom, 'head_main'), false);
    assert.equal(isFreeShapeCandidate(custom, 'sword'), false);
  },

  placeholderDropsTemplateColorsAndKeysOutCleanly() {
    const bgHex = '#22cc44';
    const bg = parseHexColor(bgHex);
    const original = paintedBox(80, 100, [210, 40, 60, 255]);
    const placeholder = renderFreePlaceholder(original, bgHex);
    let maxDist = 0, visible = 0;
    for (let i = 0; i < placeholder.width * placeholder.height; i += 1) {
      const d = channelDistance(placeholder.rgba, i * 4, bg);
      maxDist = Math.max(maxDist, d);
      if (d > 0) visible += 1;
    }
    assert.ok(visible > 100, 'placeholder silhouette is visible to the model');
    assert.ok(maxDist <= FREE_GUIDE_DISTANCE && maxDist < KEY_NEAR, `guide distance ${maxDist} must stay below KEY_NEAR ${KEY_NEAR}`);
    // Untouched placeholder is keyed out as empty (suspect).
    const cut = cutFreePart({ regionName: 'robe', x: 0, y: 0, width: 80, height: 100 }, placeholder, bg, original);
    let opaque = 0;
    for (let i = 3; i < cut.image.rgba.length; i += 4) if (cut.image.rgba[i] > 128) opaque += 1;
    assert.equal(opaque, 0, 'untouched faint placeholder keys out completely');
    assert.equal(cut.suspect, true, 'empty free-shape slot is flagged suspect');
  },

  freeCutKeepsNewShapeOutsideOldSilhouetteAndStripsNeighborBleed() {
    const bgHex = '#22cc44';
    const bg = parseHexColor(bgHex);
    const expected = createImage(120, 120);
    // Original template shape sits in the central 40..80 box.
    for (let y = 40; y < 80; y += 1) for (let x = 40; x < 80; x += 1) expected.rgba.set([100, 100, 100, 255], (y * 120 + x) * 4);
    const drawn = createImage(120, 120, [...bg, 255]);
    // Model drew a much wider new robe (20..100), well outside 40..80, plus a tiny neighbor blob touching left rim (x=0..4).
    for (let y = 20; y < 100; y += 1) for (let x = 20; x < 100; x += 1) drawn.rgba.set([190, 60, 80, 255], (y * 120 + x) * 4);
    for (let y = 55; y < 65; y += 1) for (let x = 0; x < 4; x += 1) drawn.rgba.set([40, 60, 200, 255], (y * 120 + x) * 4);
    const cut = cutFreePart({ regionName: 'robe', x: 0, y: 0, width: 120, height: 120 }, drawn, bg, expected);
    assert.equal(cut.suspect, false, 'well-drawn reshaped part is not flagged suspect');
    assert.equal(cut.image.rgba[(25 * 120 + 25) * 4 + 3], 255, 'pixels outside template alpha survive');
    assert.equal(cut.image.rgba[(60 * 120 + 1) * 4 + 3], 0, 'rim-touching neighbor blob is dropped');
  },

  explodedSheetExtractionKeysSolidBackground() {
    const bgHex = '#22cc44';
    const raw = fakeExplodedSheet(bgHex);
    const transparent = extractExplodedSheet(raw, bgHex);
    assert.equal(transparent.rgba[3], 0, 'corner background is transparent');
    // Head piece around (768, 190) remains solid opaque.
    assert.equal(transparent.rgba[(190 * transparent.width + 768) * 4 + 3], 255, 'head piece stays opaque');
    // Weapon piece around (1320, 520) remains solid opaque.
    assert.equal(transparent.rgba[(520 * transparent.width + 1320) * 4 + 3], 255, 'weapon piece stays opaque');
    assert.deepEqual(planExplodedRequest(bgHex).slots, [], 'exploded plan has no template slots');
  },

  pipelineFreeModeLeavesLockedAnchorsAndReshapesFreeParts() {
    const mkRegion = (name, x, w, h) => ({ name, pageName: 'p.png', x, y: 0, width: w, height: h, packedWidth: w, packedHeight: h, originalWidth: w, originalHeight: h, offsetX: 0, offsetY: 0, textureRotate: 0 });
    const template = {
      templateId: 'custom:free-smoke',
      version: 'v1',
      custom: {
        name: 'free-smoke', faces: 'right', idleAnimation: 'idle',
        kinds: { robe: 'body', yshou: 'limb' },
        selfCheck: { ok: true, maxAlphaDelta: 0, maxRgbDelta: 0, failedRegions: [] },
        weapon: { ok: false, reason: 'no-weapon' },
      },
      files: [],
      runtimeSets: [{
        runtimeSetId: 'r1',
        animations: [{ name: 'idle' }],
        pages: [{ pageName: 'p.png', relativePath: 'p.png' }],
        parts: [
          { regionName: 'robe', region: mkRegion('robe', 0, 80, 100), originalRelativePath: null, attachmentUses: [] },
          { regionName: 'yshou', region: mkRegion('yshou', 90, 40, 40), originalRelativePath: null, attachmentUses: [] },
        ],
      }],
    };
    const robe = paintedBox(80, 100, [120, 140, 200, 255]);
    const hand = paintedBox(40, 40, [230, 190, 160, 255]);
    const freeParts = new Map([['robe', freePlacement({ width: 80, height: 100 })]]);
    const prepared = prepareReskin({
      template,
      pagePma: createImage(200, 200),
      originals: new Map([['robe', robe], ['yshou', hand]]),
      partMode: 'free',
      freeParts,
    });
    assert.ok(prepared.placeholders.has('robe'), 'robe uses faint placeholder');
    assert.equal(prepared.placeholders.has('yshou'), false, 'hand stays solid anchor');
    assert.ok(prepared.originals.get('robe').width > 80, 'robe slot includes padding room');
    const sheet = renderSheet(prepared.sheets[0], prepared.originals, prepared.placeholders);
    const fakeResult = fakeRepaintFreeSheet(sheet, prepared.sheets[0].backgroundColor, prepared.placeholders, prepared.sheets[0]);
    const cut = cutRequest(prepared.sheets[0], fakeResult, prepared.originals, prepared.heads, prepared.pictures, prepared.freeParts);
    const robeOut = cut.parts.find((part) => part.regionName === 'robe');
    const handOut = cut.parts.find((part) => part.regionName === 'yshou');
    assert.ok(robeOut && !robeOut.suspect, 'free robe recovered cleanly');
    assert.ok(handOut && !handOut.suspect, 'anchored hand recovered cleanly');
    // Check that reshaped robe actually drew opaque pixels inside its outer padding ring (x=5..15, y=half).
    let paddedOpaque = 0;
    const midY = Math.floor(robeOut.image.height / 2);
    for (let x = 5; x < 20; x += 1) if (robeOut.image.rgba[(midY * robeOut.image.width + x) * 4 + 3] > 128) paddedOpaque += 1;
    assert.ok(paddedOpaque > 0, 'reshaped robe extends outside original box into padding');
  },

  async hostValidatesFreeSheetAndExplodedShapesAndPrompts() {
    const host = makeHost();
    const id = projectId();
    const sheet = await upload(host, id, 'sheet', 'composed', ['reskin-parts-sheet'], [10, 200, 10]);
    const design = await upload(host, id, 'design', 'generated', ['reskin-design-sheet'], [120, 60, 60]);
    const character = await upload(host, id, 'char', 'uploaded', ['reskin-target-character'], [180, 180, 180]);
    const pose = await upload(host, id, 'pose', 'generated', ['reskin-pose-image'], [60, 120, 60]);
    const guide = await upload(host, id, 'guide', 'composed', ['reskin-assembly-guide'], [40, 40, 200]);
    const weapon = await upload(host, id, 'weapon', 'uploaded', ['reskin-target-weapon'], [90, 50, 30]);
    const partRef = await upload(host, id, 'part', 'uploaded', ['reskin-part-reference'], [60, 60, 120]);
    const anchor = await upload(host, id, 'anchor', 'composed', ['reskin-style-anchor'], [9, 9, 9]);

    const accepted = [
      ['reskin-sheet-free', [sheet, pose, design]],
      ['reskin-sheet-free', [sheet, pose, design, partRef]],
      ['reskin-sheet-free', [sheet, pose, design, anchor]],
      ['reskin-sheet-free', [sheet, design, pose]],
      ['reskin-sheet-free', [sheet, design, pose, partRef]],
      ['reskin-sheet-free', [sheet, design, pose, anchor]],
      ['reskin-sheet-free', [sheet, design, guide]],
      ['reskin-sheet-free', [sheet, character, guide]],
      ['reskin-sheet-free', [sheet, design]],
      ['reskin-exploded', [design]],
      ['reskin-exploded', [design, weapon]],
      ['reskin-exploded', [character]],
      ['reskin-exploded', [character, weapon]],
    ];
    for (const [kind, refs] of accepted) {
      const req = requestFor(id, kind, refs);
      assert.equal(req.finalPrompt.includes(STYLE_LOCK_PROMPT), false, `${kind} must not append STYLE_LOCK_PROMPT`);
      assert.ok(req.finalPrompt.length + 800 <= 4000, `${kind} prompt too long: ${req.finalPrompt.length}`);
      for (const match of req.finalPrompt.matchAll(/图(\d+)/gu)) assert.ok(Number(match[1]) <= refs.length, `${kind}: references invalid 图${match[1]}`);
      for (const match of req.finalPrompt.matchAll(/Image (\d+)/gu)) assert.ok(Number(match[1]) <= refs.length, `${kind}: references invalid Image ${match[1]}`);
      const res = await dispatch(host, 'POST', '/requests', req);
      assert.equal(res.status, 200, `${kind}: ${JSON.stringify(res.body)}`);
    }

    // Pose-first role order puts reskin-pose-image before reskin-design-sheet.
    assert.ok(
      reskinRolePosition('reskin-sheet-free', 'reskin-pose-image') < reskinRolePosition('reskin-sheet-free', 'reskin-design-sheet'),
      'pose precedes design in reskin-sheet-free ROLE_ORDER',
    );
    // Pose-first prompt makes pose image authoritative and design sheet supporting-only.
    const poseFirstPrompt = requestFor(id, 'reskin-sheet-free', [sheet, pose, design]).finalPrompt;
    assert.match(poseFirstPrompt, /图2：权威已确认同姿势角色图/u);
    assert.match(poseFirstPrompt, /图3：辅助三视图设定图：仅用于补全被遮挡区域/u);
    assert.match(poseFirstPrompt, /【参考优先级】\n图2（已确认同姿势图）对所有可见外轮廓/u);
    // Design-only fallback (no pose image) keeps the design sheet authoritative.
    const designOnlyPrompt = requestFor(id, 'reskin-sheet-free', [sheet, design, guide]).finalPrompt;
    assert.match(designOnlyPrompt, /图2：权威三视图设定图/u);
    assert.match(designOnlyPrompt, /【参考优先级】\n三视图设定图（图2）对新部件的外轮廓/u);

    // Invalid free-sheet pose combinations and exploded shapes are still rejected.
    for (const badRefs of [[sheet, pose], [sheet, pose, character], [sheet, pose, guide]]) {
      const bad = await dispatch(host, 'POST', '/requests', requestFor(id, 'reskin-sheet-free', badRefs));
      assert.equal(bad.body?.error?.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID');
    }
    const badExploded = await dispatch(host, 'POST', '/requests', requestFor(id, 'reskin-exploded', [sheet, design]));
    assert.equal(badExploded.body?.error?.code, 'WORKFLOW_RESKIN_REFERENCES_INVALID');
  },

  resumeAndZipHandleExplodedRequests() {
    const plan = resumePlan([
      { kind: 'sheet', group: 0, plan: planExplodedRequest('#22cc44'), note: '', operationId: 'op1', finalPrompt: '', status: 'received', errorCode: null, suspects: [], aspectMismatch: false },
      { kind: 'exploded', group: 1, plan: planExplodedRequest('#22cc44'), note: '', operationId: null, finalPrompt: null, status: 'pending', errorCode: null, suspects: [], aspectMismatch: false },
    ], () => false);
    assert.deepEqual(plan.unsentExploded, [1]);

    const zipBytes = buildReskinZip({
      skeletonName: 'a.skel', skeletonBytes: new Uint8Array([1]),
      atlasName: 'a.atlas', atlasText: 'a.png\n',
      pages: [{ name: 'a.png', png: new Uint8Array([2]) }],
      parts: [], sheets: [], results: [],
      exploded: [{ raw: new Uint8Array([3, 4]), transparent: new Uint8Array([5, 6]) }],
      manifest: { ok: true },
    });
    const unzipped = unzipSync(zipBytes);
    assert.deepEqual([...unzipped['exploded/exploded-sheet.png']], [5, 6]);
    assert.deepEqual([...unzipped['exploded/exploded-sheet-raw.png']], [3, 4]);
  },

  slotLabelsNameMisnamedPartsAndStayStrictlyOutsideSlots() {
    assert.equal(slotLabelOf('217双刀兵', 'xiashen'), 'TORSO');
    assert.equal(slotLabelOf('217双刀兵', 'zuojiao'), 'L SHIN');
    assert.equal(slotLabelOf('217双刀兵', 'youjiao'), 'R SHIN');
    assert.equal(slotLabelOf('217双刀兵', 'jiao1'), 'L FOOT');
    assert.equal(slotLabelOf('217双刀兵', 'zuotui'), 'L THIGH');
    assert.equal(slotLabelOf('217双刀兵', 'yaodai'), 'BELT');
    assert.equal(slotLabelOf('217双刀兵', 'zuoxiaobi'), 'L FOREARM');
    assert.equal(slotLabelOf('217双刀兵', 'youdabi'), 'R UP-ARM');
    assert.equal(slotLabelOf('217双刀兵', 'wuqi', 'weapon'), 'WEAPON');
    assert.equal(slotLabelOf('custom:x', '00z_24', 'character', { nx: -0.3, ny: 0.8 }), 'L LEG');
    assert.equal(slotLabelOf('custom:x', '00z_24', 'character', { nx: 0, ny: 0.4 }), 'TORSO');

    const bgHex = '#21d9d9';
    const bg = parseHexColor(bgHex);
    const parts = [
      { regionName: 'zuotui', width: 120, height: 120 },
      { regionName: 'jiao1', width: 40, height: 30 },
    ];
    const labels = new Map([['zuotui', 'L THIGH'], ['jiao1', 'L FOOT']]);
    const [plan] = planSheets(parts, bgHex, 3, { labels, labelBand: LABEL_BAND_PX });
    assert.equal(plan.labelBand, LABEL_BAND_PX);
    assert.ok(plan.slots.every((s) => s.y >= LABEL_BAND_PX + 24), 'top shelf reserves label band');
    const sheet = renderSheet(plan, new Map([['zuotui', paintedBox(120, 120, [90, 40, 120, 255])], ['jiao1', paintedBox(40, 30, [80, 60, 40, 255])]]));
    // Verify label pixels exist strictly above slot.y and assessSheet still treats empty area as valid.
    for (const s of plan.slots) {
      let labelInk = 0;
      for (let y = Math.max(0, s.y - LABEL_BAND_PX); y < s.y - 2; y += 1) {
        for (let x = Math.max(0, s.x - 16); x < Math.min(sheet.width, s.x + s.width + 16); x += 1) {
          if (channelDistance(sheet.rgba, (y * sheet.width + x) * 4, bg) > 40) labelInk += 1;
        }
      }
      assert.ok(labelInk > 10, `label drawn above ${s.regionName}`);
    }
    const probe = createImage(sheet.width, sheet.height, [...bg, 255]);
    for (const s of plan.slots) drawSlotLabel(probe, s, labels.get(s.regionName), bgHex, LABEL_BAND_PX);
    const assessed = assessSheet(plan, probe);
    assert.equal(assessed.layoutOk, true, 'label pills do not trip assessSheet');
  },

  poseCompositeKeepsPosePixelsAndMarksOccludedAreaWithFaintGuide() {
    const bgHex = '#21d9d9';
    const bg = parseHexColor(bgHex);
    const padded = createImage(100, 100);
    for (let y = 20; y < 80; y += 1) for (let x = 20; x < 80; x += 1) padded.rgba.set([100, 70, 50, 255], (y * 100 + x) * 4);
    const poseCutout = createImage(100, 100);
    // Top half visible from pose image (indigo cloth); bottom half occluded behind front skirt.
    for (let y = 20; y < 50; y += 1) for (let x = 20; x < 80; x += 1) poseCutout.rgba.set([55, 50, 110, 255], (y * 100 + x) * 4);
    // Newly grown ribbon extending outside original left edge.
    for (let y = 30; y < 45; y += 1) for (let x = 5; x < 20; x += 1) poseCutout.rgba.set([150, 80, 100, 255], (y * 100 + x) * 4);
    const out = renderFreePoseSlot(poseCutout, padded, bgHex);
    assert.deepEqual([...out.rgba.subarray((35 * 100 + 50) * 4, (35 * 100 + 50) * 4 + 4)], [55, 50, 110, 255], 'visible pose pixel kept crisp');
    assert.deepEqual([...out.rgba.subarray((35 * 100 + 10) * 4, (35 * 100 + 10) * 4 + 4)], [150, 80, 100, 255], 'grown pose pixel kept in padding');
    const occDist = channelDistance(out.rgba, (65 * 100 + 50) * 4, bg);
    assert.ok(occDist > 0 && occDist <= FREE_GUIDE_DISTANCE && occDist < KEY_NEAR, `occluded pixel uses faint guide tone (dist=${occDist})`);
    assert.equal(out.rgba[(10 * 100 + 10) * 4 + 3], 0, 'empty padding stays transparent');
  },

  customLabelsOverrideAndAuditCatchesNamePositionConflicts() {
    const overridden = { templateId: '217双刀兵', custom: { faces: 'right', kinds: { xiashen: 'body' }, labels: { xiashen: ' chest plate ' } } };
    assert.equal(slotLabelOf(overridden, 'xiashen'), 'CHEST PLATE');
    assert.equal(slotLabelOf(overridden, 'zuojiao'), 'L SHIN');

    const parts = ['xiashen', 'zuojiao', 'head', 'xiabai', 'jianjia1', '00z_24', 'zuoshou', 'tx_glow', 'wuqi'].map((regionName) => ({ regionName }));
    const kinds = {
      xiashen: 'body', zuojiao: 'limb', head: 'head', xiabai: 'body',
      jianjia1: 'body', '00z_24': 'body', zuoshou: 'limb', tx_glow: 'effect', wuqi: 'weapon',
    };
    const template = { templateId: 'custom-audit01', custom: { faces: 'other', kinds }, runtimeSets: [{ parts }] };
    const hints = new Map([
      ['xiashen', { nx: 0, ny: 0.42 }],
      ['zuojiao', { nx: -0.2, ny: 0.78 }],
      ['head', { nx: 0, ny: 0.65 }],
      ['xiabai', { nx: 0, ny: 0.4 }],
      ['jianjia1', { nx: 0, ny: 0.68 }],
      ['00z_24', { nx: -0.25, ny: 0.76 }],
      ['zuoshou', { nx: 0.3, ny: 0.5 }],
      ['tx_glow', { nx: 0, ny: 0.6 }],
      ['wuqi', { nx: 0.4, ny: 0.6 }],
    ]);
    const issues = new Map(auditTemplateParts(template, kinds, hints).map((item) => [item.regionName, item]));
    assert.deepEqual([issues.get('xiashen')?.severity, issues.get('xiashen')?.suggestedLabel], ['warn', 'TORSO']);
    assert.deepEqual([issues.get('zuojiao')?.severity, issues.get('zuojiao')?.suggestedLabel, issues.get('zuojiao')?.suggestedKind], ['warn', 'L SHIN', 'body']);
    assert.equal(issues.get('head')?.severity, 'warn');
    assert.notEqual(issues.get('head')?.suggestedLabel, 'HEAD');
    assert.deepEqual([issues.get('xiabai')?.severity, issues.get('xiabai')?.suggestedLabel], ['warn', 'TORSO']);
    assert.deepEqual([issues.get('jianjia1')?.severity, issues.get('jianjia1')?.suggestedLabel], ['warn', 'HIP GUARD']);
    assert.deepEqual([issues.get('00z_24')?.severity, issues.get('00z_24')?.suggestedLabel], ['info', 'L LEG']);
    assert.deepEqual([issues.get('zuoshou')?.severity, issues.get('zuoshou')?.suggestedLabel], ['info', 'R HAND']);
    assert.equal(issues.has('tx_glow'), false);
    assert.equal(issues.has('wuqi'), false);

    // Once reviewed labels are set, those issues resolve cleanly.
    const remaining = new Map(auditTemplateParts(template, kinds, hints, {
      xiashen: 'TORSO', zuojiao: 'L SHIN', xiabai: 'TORSO', jianjia1: 'HIP GUARD', '00z_24': 'L LEG', zuoshou: 'L HAND',
    }).map((item) => [item.regionName, item]));
    assert.deepEqual([...remaining.keys()], ['head']);
  },

  freePoseFilteringDropsDetachedRibbonsAndShreddedScrapsAndBuildsSlotNotes() {
    // 1. limitFreeOutside keeps near connected growth and drops detached floating ribbons & far extensions.
    const w = 100, h = 60;
    const solidBits = new Uint8Array(w * h);
    for (let y = 20; y < 40; y += 1) for (let x = 20; x < 40; x += 1) solidBits[y * w + x] = 1;
    const outsideBits = new Uint8Array(w * h);
    // Attached sleeve growth (x=40..48, within reach=10)
    for (let y = 25; y < 35; y += 1) for (let x = 40; x < 49; x += 1) outsideBits[y * w + x] = 1;
    // Too-far tail attached to the sleeve (x=49..65, beyond reach=10)
    for (let y = 28; y < 32; y += 1) for (let x = 49; x < 65; x += 1) outsideBits[y * w + x] = 1;
    // Detached floating ribbon scrap (x=75..88, not touching solid)
    for (let y = 10; y < 22; y += 1) for (let x = 75; x < 88; x += 1) outsideBits[y * w + x] = 1;
    const limited = limitFreeOutside({ width: w, height: h, bits: outsideBits }, { width: w, height: h, bits: solidBits }, 10);
    assert.equal(limited.bits[30 * w + 44], 1, 'near connected growth kept');
    assert.equal(limited.bits[30 * w + 58], 0, 'far extension capped');
    assert.equal(limited.bits[15 * w + 80], 0, 'detached floating ribbon dropped');

    // 2. pruneFreePoseCutout strips tiny specks, keeps cohesive garment, and rejects shredded/occluded scraps.
    const cohesive = createImage(60, 60);
    const origMask = new Uint8Array(60 * 60);
    for (let y = 10; y < 50; y += 1) for (let x = 10; x < 50; x += 1) origMask[y * 60 + x] = 1;
    // 24x24 solid visible patch inside original (576px, ~36% coverage) + tiny 3x3 stray speck outside.
    for (let y = 18; y < 42; y += 1) for (let x = 18; x < 42; x += 1) cohesive.rgba.set([80, 70, 120, 255], (y * 60 + x) * 4);
    for (let y = 2; y < 5; y += 1) for (let x = 2; x < 5; x += 1) cohesive.rgba.set([30, 30, 30, 255], (y * 60 + x) * 4);
    const keepRes = pruneFreePoseCutout(cohesive, origMask, 1600);
    assert.equal(keepRes.keep, true, 'cohesive garment kept');
    assert.equal(cohesive.rgba[(3 * 60 + 3) * 4 + 3], 0, 'tiny detached speck stripped');

    // Shredded spiderweb (5 disjoint equal patches totaling < 45% largest share) falls back to faint guide.
    const shredded = createImage(80, 80);
    const origMask2 = new Uint8Array(80 * 80);
    origMask2.fill(1);
    for (let i = 0; i < 5; i += 1) {
      const ox = i * 16;
      for (let y = 10; y < 22; y += 1) for (let x = ox + 1; x < ox + 13; x += 1) shredded.rgba.set([20, 20, 20, 255], (y * 80 + x) * 4);
    }
    const shredRes = pruneFreePoseCutout(shredded, origMask2, 2000);
    assert.equal(shredRes.keep, false, 'shredded multi-scrap cutout falls back to faint guide');

    // 3. freeSheetSlotNote builds concise anti-duplication lines from actual sheet labels and stays under prompt budget.
    const plan = {
      sheetIndex: 0, width: 1024, height: 1536, scale: 1, backgroundColor: '#21d9d9', detailLossWarning: false,
      slots: [
        { regionName: 'xiashen', x: 0, y: 0, width: 100, height: 100, label: 'TORSO' },
        { regionName: 'jianjia3', x: 120, y: 0, width: 80, height: 80, label: 'L SHOULDER' },
        { regionName: 'jianjia2', x: 220, y: 0, width: 80, height: 80, label: 'R SHOULDER' },
        { regionName: 'yaodai', x: 320, y: 0, width: 80, height: 40, label: 'BELT' },
        { regionName: 'xiabai', x: 420, y: 0, width: 80, height: 100, label: 'FRONT HEM' },
      ],
    };
    const note = freeSheetSlotNote(plan);
    assert.match(note, /L SHOULDER、R SHOULDER、BELT、FRONT HEM/u);
    assert.match(note, /BELT（腰带）槽位仅绘制腰带\/腰封本体，不要重复画出裙摆或前摆/u);
    assert.equal(freeSheetSlotNote({ ...plan, slots: [plan.slots[0]] }), '');
    const compiled = compileWorkflowPrompt({
      outputKind: 'reskin-sheet-free',
      references: [
        { imageId: 's', version: 'v1', sha256: 'x', sourceKind: 'composed', roles: ['reskin-parts-sheet'] },
        { imageId: 'd', version: 'v1', sha256: 'y', sourceKind: 'generated', roles: ['reskin-design-sheet'] },
        { imageId: 'p', version: 'v1', sha256: 'z', sourceKind: 'generated', roles: ['reskin-pose-image'] },
      ],
      userPrompt: note,
      correctionPrompt: '',
      richness: 'standard',
      handheldScope: 'include',
      parameters: { size: '1024x1536', background: 'solid', backgroundColor: '#21d9d9', quality: 'auto' },
      ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
    });
    assert.ok(/HAND（手）与 FOOT（脚\/鞋）槽位/u.test(compiled) && /手腕或脚踝/u.test(compiled), 'free sheet prompt guides hand/foot styling and joint alignment');
    assert.match(compiled, /TORSO（躯干）顶部颈部与领口衔接区须完整画实/u);
    assert.match(compiled, /严禁在 V 领或圆领内部留出纯色背景空洞/u);
    assert.ok(compiled.length + 800 <= 4000, `combined prompt too long: ${compiled.length}`);

    const collarNote = freeSheetSlotNote({
      ...plan,
      slots: [...plan.slots, { regionName: 'yi', x: 520, y: 0, width: 60, height: 60, label: 'LAPEL' }],
    });
    assert.match(collarNote, /TORSO 顶部颈部肤色与内领打底仍须画实闭合、严禁掏空露背景/u);

    // Small hand/foot cutouts (e.g. 16x12 at 1x -> 32x24 at 2x = 768px origTotal, ~300px drawn) stay kept rather than falling back.
    const smallFoot = createImage(40, 40);
    const smallOrig = new Uint8Array(40 * 40);
    for (let y = 10; y < 30; y += 1) for (let x = 10; x < 30; x += 1) smallOrig[y * 40 + x] = 1;
    for (let y = 12; y < 28; y += 1) for (let x = 12; x < 28; x += 1) smallFoot.rgba.set([60, 50, 80, 255], (y * 40 + x) * 4);
    assert.equal(pruneFreePoseCutout(smallFoot, smallOrig, 400).keep, true, 'compact hand/foot pose cutout is preserved');

    // 4. SHIN/LEG vs FOOT and FOREARM vs HAND anti-duplication notes fire when paired on a sheet.
    const limbPlan = {
      ...plan,
      slots: [
        ...plan.slots,
        { regionName: 'zuojiao', x: 520, y: 0, width: 80, height: 80, label: 'L SHIN' },
        { regionName: 'jiao1', x: 620, y: 0, width: 40, height: 30, label: 'L FOOT' },
        { regionName: 'zuoxiaobi', x: 680, y: 0, width: 70, height: 70, label: 'L FOREARM' },
        { regionName: 'zuoshou', x: 760, y: 0, width: 50, height: 50, label: 'L HAND' },
        { regionName: 'jia1', x: 820, y: 0, width: 80, height: 80, label: 'L SASH/HEM' },
        { regionName: 'jia2', x: 900, y: 0, width: 80, height: 80, label: 'R SASH/HEM' },
      ],
    };
    const limbNote = freeSheetSlotNote(limbPlan);
    assert.match(limbNote, /SHIN\/LEG（小腿\/腿）槽位仅绘制下肢或裤腿（不含鞋脚）/u);
    assert.match(limbNote, /FOREARM（小臂）槽位仅绘制手臂\/衣袖（不含手掌）/u);
    assert.match(limbNote, /SASH\/RIBBON\/CAPE（飘带\/绶带\/披风）槽位.*带圆润腰部连接根部的连续飘带/u);
    assert.match(limbNote, /严禁在 SHIN\/LEG\/FOREARM 槽位上重复画出飘带/u);
    const fullCompiled = compileWorkflowPrompt({
      outputKind: 'reskin-sheet-free',
      references: [
        { imageId: 's', version: 'v1', sha256: 'x', sourceKind: 'composed', roles: ['reskin-parts-sheet'] },
        { imageId: 'p', version: 'v1', sha256: 'z', sourceKind: 'generated', roles: ['reskin-pose-image'] },
        { imageId: 'd', version: 'v1', sha256: 'y', sourceKind: 'generated', roles: ['reskin-design-sheet'] },
        { imageId: 'r', version: 'v1', sha256: 'w', sourceKind: 'uploaded', roles: ['reskin-part-reference'] },
      ],
      userPrompt: limbNote,
      correctionPrompt: '',
      richness: 'standard',
      handheldScope: 'include',
      parameters: { size: '1024x1536', background: 'solid', backgroundColor: '#21d9d9', quality: 'auto' },
      ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
    });
    assert.match(fullCompiled, /SASH\/RIBBON\/HEM\/SKIRT\/CAPE.*从圆润连接根部到自然末端完整绘出/u);
    assert.ok(fullCompiled.length + 800 <= 4000, `4-ref pose-first prompt + full slot note stays in budget (${fullCompiled.length})`);
  },

  adaptivePlacementAndOccludedVsAbsentGuidesWorkCleanly() {
    // 1. Extremity & core anatomy helpers across shipped and custom templates.
    assert.equal(isExtremityForOutsideGrowth('217双刀兵', 'head'), true);
    assert.equal(isExtremityForOutsideGrowth('217双刀兵', 'youshou'), true);
    assert.equal(isExtremityForOutsideGrowth('217双刀兵', 'jiao1'), true);
    assert.equal(isExtremityForOutsideGrowth('217双刀兵', 'youxiaobi'), true);
    assert.equal(isExtremityForOutsideGrowth('6014蔡文姬', 'youwan_a'), true);
    assert.equal(isExtremityForOutsideGrowth('217双刀兵', 'xiabai'), false);
    assert.equal(isExtremityForOutsideGrowth('217双刀兵', 'xiashen'), false);
    assert.equal(isExtremityForOutsideGrowth('217双刀兵', 'zuojiao'), false);
    assert.equal(isCoreAnatomy('217双刀兵', 'xiashen'), true);
    assert.equal(isCoreAnatomy('217双刀兵', 'youtui'), true);
    assert.equal(isCoreAnatomy('217双刀兵', 'youdabi'), true);
    assert.equal(isCoreAnatomy('217双刀兵', 'jianjia2'), false);
    assert.equal(isCoreAnatomy('217双刀兵', 'jia1'), false);
    assert.equal(isCoreAnatomy('6013孙尚香', 'tuijia'), false);

    // 2. Adaptive placement: anchors get generous 0.35 (min 12), non-widened get tight 0.10 (min 8), grown expands grown sides only.
    const anchor = adaptiveFreePlacement({ width: 22, height: 16 }, null, { isAnchor: true });
    assert.deepEqual(anchor, { width: 46, height: 40, offsetX: -12, offsetY: -12 });
    const tight = adaptiveFreePlacement({ width: 100, height: 120 });
    assert.deepEqual(tight, { width: 124, height: 144, offsetX: -12, offsetY: -12 });
    assert.ok(tight.width < freePlacement({ width: 100, height: 120 }).width, 'non-widened box is tighter than legacy 0.25 freePlacement');
    const grownRight = adaptiveFreePlacement({ width: 80, height: 100 }, { minX: 10, minY: 10, maxX: 115, maxY: 90 });
    assert.equal(grownRight.offsetX, -10, 'ungrown left stays tight');
    assert.equal(grownRight.offsetY, -10, 'ungrown top stays tight');
    assert.ok(grownRight.offsetX + grownRight.width >= 124, 'grown right covers outside bounds + margin');
    // Cloth-chain slots allow up to FREE_CLOTH_MAX_ROOM (1.15x) outward growth when carrying real ribbons.
    assert.equal(FREE_CLOTH_MAX_ROOM, 1.15);
    const clothGrown = adaptiveFreePlacement({ width: 70, height: 56 }, { minX: -75, minY: -20, maxX: 70, maxY: 120 }, { isClothChain: true });
    assert.equal(clothGrown.offsetX, -81, 'cloth chain expands up to 1.15x left');
    assert.ok(clothGrown.height > 150, `cloth chain expands generously vertically (${clothGrown.height})`);
    const clothTight = adaptiveFreePlacement({ width: 70, height: 56 }, null, { isClothChain: true });
    assert.deepEqual(clothTight, adaptiveFreePlacement({ width: 70, height: 56 }), 'cloth chain without outside growth stays tight');

    // 3. renderFreePoseSlot only paints faint guide over truly occluded pixels, NEVER over empty-background absent pixels.
    const bgHex = '#21d9d9';
    const bg = parseHexColor(bgHex);
    const padded = createImage(100, 100);
    for (let y = 20; y < 80; y += 1) for (let x = 20; x < 80; x += 1) padded.rgba.set([120, 80, 60, 255], (y * 100 + x) * 4);
    const poseCutout = createImage(200, 200); // 2× detail!
    // Top third visible (y=20..40 -> 40..80 at 2×); middle third truly occluded (y=40..60); bottom third absent on pose bg (y=60..80).
    for (let y = 40; y < 80; y += 1) for (let x = 40; x < 160; x += 1) poseCutout.rgba.set([50, 90, 160, 255], (y * 200 + x) * 4);
    const occBits = new Uint8Array(100 * 100);
    const absBits = new Uint8Array(100 * 100);
    for (let y = 40; y < 60; y += 1) for (let x = 20; x < 80; x += 1) occBits[y * 100 + x] = 1;
    for (let y = 60; y < 80; y += 1) for (let x = 20; x < 80; x += 1) absBits[y * 100 + x] = 1;
    const out = renderFreePoseSlot(poseCutout, padded, bgHex, {
      occludedMask: { width: 100, height: 100, bits: occBits },
      absentMask: { width: 100, height: 100, bits: absBits },
    });
    assert.deepEqual([out.width, out.height], [200, 200], 'preserves 2x pose cutout resolution');
    assert.deepEqual([...out.rgba.subarray((60 * 200 + 100) * 4, (60 * 200 + 100) * 4 + 4)], [50, 90, 160, 255], 'visible pose pixel kept crisp');
    const occDist = channelDistance(out.rgba, (100 * 200 + 100) * 4, bg);
    assert.ok(occDist > 0 && occDist <= FREE_GUIDE_DISTANCE, `truly occluded area gets faint guide (dist=${occDist})`);
    assert.equal(out.rgba[(140 * 200 + 100) * 4 + 3], 0, 'absent background area gets NO faint guide (stays transparent)');
    // renderFreePlaceholder also skips absent pixels, and transparentBackground=true keeps non-guide pixels alpha=0.
    const ph = renderFreePlaceholder(padded, bgHex, { width: 100, height: 100, bits: absBits });
    assert.ok(channelDistance(ph.rgba, (50 * 100 + 50) * 4, bg) > 0, 'present region keeps guide in placeholder');
    assert.equal(channelDistance(ph.rgba, (70 * 100 + 50) * 4, bg), 0, 'absent region cleared to background in placeholder');
    const phTrans = renderFreePlaceholder(padded, bgHex, { width: 100, height: 100, bits: absBits }, true);
    assert.equal(phTrans.rgba[(50 * 100 + 50) * 4 + 3], 255, 'guide pixel stays opaque in transparentBackground mode');
    assert.equal(phTrans.rgba[(70 * 100 + 50) * 4 + 3], 0, 'absent pixel stays transparent in transparentBackground mode');
    assert.equal(phTrans.rgba[(5 * 100 + 5) * 4 + 3], 0, 'padding pixel stays transparent in transparentBackground mode');

    // Verify prepareReskin + cutRequest does not falsely flag a slim fallback part with absentMask as suspect.
    const mkRegion = (name, x, w, h) => ({ name, pageName: 'p.png', x, y: 0, width: w, height: h, packedWidth: w, packedHeight: h, originalWidth: w, originalHeight: h, offsetX: 0, offsetY: 0, textureRotate: 0 });
    const slimTemplate = {
      templateId: 'custom:slim-absent', version: 'v1',
      custom: { name: 'slim-absent', faces: 'right', idleAnimation: 'idle', kinds: { strap: 'body' }, selfCheck: { ok: true, maxAlphaDelta: 0, maxRgbDelta: 0, failedRegions: [] }, weapon: { ok: false, reason: 'no-weapon' } },
      files: [], runtimeSets: [{ runtimeSetId: 'r1', animations: [{ name: 'idle' }], pages: [{ pageName: 'p.png', relativePath: 'p.png' }], parts: [{ regionName: 'strap', region: mkRegion('strap', 0, 100, 100), originalRelativePath: null, attachmentUses: [] }] }],
    };
    const slimOrig = createImage(100, 100);
    // Slim 16×24 part (~3.8% of 100×100 box, < 8% of full box!) with half marked absent.
    for (let y = 38; y < 62; y += 1) for (let x = 42; x < 58; x += 1) slimOrig.rgba.set([100, 100, 140, 255], (y * 100 + x) * 4);
    const slimBox = adaptiveFreePlacement({ width: 100, height: 100 }); // 120×120
    const slimAbsBits = new Uint8Array(slimBox.width * slimBox.height);
    for (let y = 60; y < 80; y += 1) for (let x = 45; x < 75; x += 1) slimAbsBits[y * slimBox.width + x] = 1;
    const slimPrep = prepareReskin({
      template: slimTemplate, pagePma: createImage(120, 120), originals: new Map([['strap', slimOrig]]),
      partMode: 'free', freeParts: new Map([['strap', slimBox]]),
      absentMasks: new Map([['strap', { width: slimBox.width, height: slimBox.height, bits: slimAbsBits }]]),
    });
    assert.equal(slimPrep.pictures.get('strap').rgba[3], 0, 'prepared placeholder picture keeps alpha=0 outside guide');
    const slimPlan = slimPrep.sheets[0], slimSlot = slimPlan.slots[0], slimBg = parseHexColor(slimPlan.backgroundColor);
    const slimRes = createImage(slimPlan.width, slimPlan.height, [...slimBg, 255]);
    // Paint the slim non-absent area (~4% of slot area, ~100% of remaining guide area).
    const gx0 = slimSlot.x + Math.round(slimSlot.width * 0.43), gx1 = slimSlot.x + Math.round(slimSlot.width * 0.57);
    const gy0 = slimSlot.y + Math.round(slimSlot.height * 0.40), gy1 = slimSlot.y + Math.round(slimSlot.height * 0.52);
    for (let y = gy0; y < gy1; y += 1) for (let x = gx0; x < gx1; x += 1) slimRes.rgba.set([190, 50, 80, 255], (y * slimPlan.width + x) * 4);
    const slimCut = cutRequest(slimPlan, slimRes, slimPrep.originals, slimPrep.heads, slimPrep.pictures, slimPrep.freeParts);
    assert.equal(slimCut.parts[0].suspect, false, 'slim fallback part with absentMask is not falsely flagged suspect');
    assert.ok(slimCut.parts[0].overlap > 0.4, `overlap reflects guide area, not full box (${slimCut.parts[0].overlap})`);

    // 4. dropMaskSpecks keeps thin flowing 2px ribbons (>= 24px) while dropping tiny specks (< 24px).
    const bits = new Uint8Array(60 * 60);
    for (let x = 5; x < 35; x += 1) { bits[20 * 60 + x] = 1; bits[21 * 60 + x] = 1; } // 2×30 = 60px thin ribbon
    for (let y = 40; y < 43; y += 1) for (let x = 40; x < 43; x += 1) bits[y * 60 + x] = 1; // 3×3 = 9px speck
    const cleaned = dropMaskSpecks({ width: 60, height: 60, bits }, 24);
    assert.equal(cleaned.bits[20 * 60 + 20], 1, 'thin flowing ribbon survives speck filter');
    assert.equal(cleaned.bits[41 * 60 + 41], 0, 'tiny 9px speck dropped');
    assert.equal(FREE_OUTSIDE_REACH_SHARE, 0.38);
  },

  extractFreePartsFromPoseDetectsAbsentSlotsPreservesRibbonsAndTightensBoxes() {
    const loaded = loadDistTemplate('217双刀兵');
    const skel = loaded.readBytes(loaded.runtime.skeletonPath);
    const doc = readSkel(skel);
    const orig = loaded.loadOriginals();
    let page = null;
    const all = new Map(loaded.runtime.parts.map((p) => [p.regionName, orig.get(p.regionName) ?? extractOriginalPart(page ??= loaded.loadPagePma(), p.region)]));
    const frame = renderIdle(skel, all, { hiddenSlots: weaponSlots(loaded.template, doc) });
    const freeBoxes = new Map();
    for (const part of classifyParts(loaded.template)) {
      if (part.lane !== 'character' || !isFreeShapeCandidate(loaded.template, part.regionName)) continue;
      if (!partUses(doc, part.regionName).length) continue;
      freeBoxes.set(part.regionName, freePlacement({ width: part.region.originalWidth, height: part.region.originalHeight }));
    }
    const bg = [33, 217, 33];
    // 1. Unchanged recolored pose -> 0 absent regions and tight non-widened placements.
    const unchanged = makeImage(1024, 1024, (x, y) => {
      const at = (y * 1024 + x) * 4;
      if (frame.guide.rgba[at + 3] < 128) return [...bg, 255];
      return [frame.guide.rgba[at + 2], Math.min(frame.guide.rgba[at + 1], 150), frame.guide.rgba[at], 255];
    });
    const baseExt = extractFreePartsFromPose({ template: loaded.template, doc, frame, pose: unchanged, originals: all }, freeBoxes);
    assert.equal(baseExt.matched, true);
    assert.equal(baseExt.absentRegions.size, 0, 'unchanged pose has zero absent regions');
    assert.ok(baseExt.placements.get('xiabai').width < freeBoxes.get('xiabai').width, 'non-widened FRONT HEM box is tightened');
    assert.ok(baseExt.placements.get('jiao1').width > freeBoxes.get('jiao1').width, 'joint anchor FOOT gets generous padding');

    // 2. Erase jianjia1 (slot 6) & jianjia2 (slot 0) to background, and add a long thin 4px ribbon extending 140px left from xiabai/jia1!
    const absentSlots = new Set([1, 7]); // 1-based slotAt values for jianjia2 (0) and jianjia1 (6)
    const modified = makeImage(1024, 1024, (x, y) => {
      const at = (y * 1024 + x) * 4;
      const slot = frame.slotAt[y * 1024 + x];
      if (frame.guide.rgba[at + 3] >= 128 && !absentSlots.has(slot)) {
        return [frame.guide.rgba[at + 2], Math.min(frame.guide.rgba[at + 1], 150), frame.guide.rgba[at], 255];
      }
      return [...bg, 255];
    });
    // Draw a thin flowing ribbon (height 12px, length 160px) extending left from jia1/zuojiao around y=696..708 (x=180..340).
    const ribbonBits = new Uint8Array(1024 * 1024);
    for (let y = 696; y < 708; y += 1) for (let x = 180; x < 340; x += 1) {
      modified.rgba.set([185, 50, 145, 255], (y * 1024 + x) * 4);
      if (frame.guide.rgba[(y * 1024 + x) * 4 + 3] < 128) ribbonBits[y * 1024 + x] = 1;
    }
    const modExt = extractFreePartsFromPose({ template: loaded.template, doc, frame, pose: modified, originals: all }, freeBoxes);
    assert.equal(modExt.matched, true);
    assert.equal(modExt.absentRegions.has('jianjia1'), true, 'erased non-core pauldron jianjia1 detected as absent');
    assert.equal(modExt.absentRegions.has('xiashen'), false, 'core torso is never absent');
    assert.equal(modExt.absentRegions.has('youdabi'), false, 'core arm is never absent');
    // Forearms/hands must NOT claim the outside ribbon (boxes stay tight).
    assert.equal(modExt.placements.get('zuoxiaobi').offsetX, -8, 'forearm extremity stays tight and never claims ribbon');
    assert.equal(modExt.placements.get('youxiaobi').offsetX, -8, 'forearm extremity stays tight and never claims ribbon');
    // Without excludeOutsideMask, a non-extremity slot beside the ribbon (jia1 or zuojiao) expands leftward to capture it.
    const expandedWithoutExclude = modExt.placements.get('jia1').width > baseExt.placements.get('jia1').width
      || modExt.placements.get('zuojiao').width > baseExt.placements.get('zuojiao').width;
    assert.equal(expandedWithoutExclude, true, 'non-extremity slot captures outside ribbon when not excluded');
    // With excludeOutsideMask covering that ribbon (as when owned by backAccessory), those slots stay tight and do not duplicate it.
    const exclExt = extractFreePartsFromPose(
      { template: loaded.template, doc, frame, pose: modified, originals: all },
      freeBoxes,
      { excludeOutsideMask: { width: 1024, height: 1024, bits: ribbonBits } },
    );
    assert.equal(exclExt.matched, true);
    assert.deepEqual(exclExt.placements.get('jia1'), baseExt.placements.get('jia1'), 'excludeOutsideMask prevents jia1 from expanding into excluded ribbon');
    assert.deepEqual(exclExt.placements.get('zuojiao'), baseExt.placements.get('zuojiao'), 'excludeOutsideMask prevents zuojiao from expanding into excluded ribbon');

    // 3. Free mode sheet planning uses spacious per-sheet caps, splits crowded sheets cleanly, and supports skipRegions.
    assert.equal(FREE_MIN_SHORT_SIDE, 24);
    assert.equal(FREE_MIN_SCALE, 0.75);
    assert.equal(FREE_MAX_SLOTS_PER_SHEET, 16);
    for (const templateId of listDistTemplateIds()) {
      const tmpl = loadDistTemplate(templateId).template;
      const skipWpn = firstGenerationSkippedWeapons(tmpl, 'free', true);
      const freeSlotCount = sheetSizes(tmpl, freePartsPreviewMap(tmpl), skipWpn.size ? skipWpn : undefined).length;
      const expectedMinSheets = Math.min(FREE_SHEET_MAX_COUNT, Math.max(1, Math.ceil(freeSlotCount / FREE_MAX_SLOTS_PER_SHEET)));
      const plans = estimateFirstGenerationSheets(tmpl, 'free', skipWpn.size ? skipWpn : undefined);
      assert.ok(plans.every((p) => !p.detailLossWarning), `${templateId}: no detailLossWarning in free mode`);
      assert.ok(plans.every((p) => p.scale >= FREE_MIN_SCALE), `${templateId}: scale >= ${FREE_MIN_SCALE}`);
      assert.ok(plans.length >= expectedMinSheets, `${templateId}: free mode uses >= ${expectedMinSheets} sheets for ${freeSlotCount} slots (got ${plans.length})`);
      assert.ok(plans.every((p) => p.slots.length <= FREE_MAX_SLOTS_PER_SHEET || plans.length === FREE_SHEET_MAX_COUNT), `${templateId}: <= ${FREE_MAX_SLOTS_PER_SHEET} slots/sheet`);
      if (plans.length > 1) {
        const counts = plans.map((p) => p.slots.length);
        assert.ok(Math.max(...counts) - Math.min(...counts) <= 4, `${templateId} free mode balanced slot counts (${counts.join('/')})`);
        const fills = plans.map((p) => p.slots.reduce((sum, s) => sum + s.width * s.height, 0) / (p.width * p.height));
        assert.ok(fills.every((f) => f >= 0.22), `${templateId} free mode healthy fill (${fills.map((f) => f.toFixed(3)).join('/')})`);
        if (templateId === '主角2') {
          assert.ok(fills.every((f) => f >= 0.45) && Math.max(...fills) - Math.min(...fills) <= 0.12, `主角2 free mode balanced fill (${fills.map((f) => f.toFixed(3)).join('/')})`);
        }
      }
    }
    const diaochan = loadDistTemplate('6020貂蝉').template;
    const diaochanPlans = estimateFirstGenerationSheets(diaochan, 'free', firstGenerationSkippedWeapons(diaochan, 'free', true));
    // 6020貂蝉's sanbing has active mesh deform keyframes, so 4-gate audit protects it on-sheet (mesh_preserving_repaint, weapon: 0):
    assert.deepEqual(firstGenerationRequests(diaochan, diaochanPlans.length, true), { sheets: diaochanPlans.length, weapon: 0, total: diaochanPlans.length });
    const zhenji = loadDistTemplate('6019甄姬').template;
    const zhenjiPlans = estimateFirstGenerationSheets(zhenji, 'free', firstGenerationSkippedWeapons(zhenji, 'free', true));
    assert.deepEqual(firstGenerationRequests(zhenji, zhenjiPlans.length, true), { sheets: zhenjiPlans.length, weapon: 1, total: zhenjiPlans.length + 1 });
    const wpn = reshapedWeaponOf(loaded.template);
    assert.ok(wpn, '217双刀兵 has reshapable weapon');
    const skip = new Set([wpn, ...modExt.absentRegions]);
    const prep = prepareReskin({
      template: loaded.template, pagePma: loaded.loadPagePma(), originals: orig,
      heads: true, partMode: 'free', freeParts: modExt.placements, poseParts: modExt.parts,
      occludedMasks: modExt.occludedMasks, absentMasks: modExt.absentMasks, skipRegions: skip,
    });
    assert.equal(prep.sheets.flatMap((s) => s.slots).some((s) => skip.has(s.regionName)), false, 'skipped weapon/absent slots omitted from sheets');
    assert.ok(prep.originals.has(wpn), 'skipped weapon still present in prepared.originals for weapon request');
    assert.equal(sheetSizes(loaded.template, undefined, skip).some((s) => skip.has(s.regionName)), false, 'sheetSizes respects skipRegions');

    // 4. Transparent-background pose PNG with pure black clothing/outlines keeps silhouette intact (no black-background flood-fill).
    const transparentDarkPose = makeImage(1024, 1024, (x, y) => {
      const at = (y * 1024 + x) * 4;
      return frame.guide.rgba[at + 3] >= 128 ? [12, 12, 16, 255] : [0, 0, 0, 0];
    });
    const transExt = extractFreePartsFromPose({ template: loaded.template, doc, frame, pose: transparentDarkPose, originals: all }, freeBoxes);
    assert.equal(transExt.matched, true, 'transparent-bg dark pose matches template cleanly');
    assert.equal(transExt.absentRegions.size, 0, 'dark clothing on transparent-bg pose is not eroded as background');
  },

  defaultTemplateWeaponSkipsWeaponsWithoutReference() {
    const t6014 = loadDistTemplate('6014蔡文姬').template;
    const t205 = loadDistTemplate('205张让').template;
    const t216 = loadDistTemplate('216火攻兵1').template;
    // 1. Rigid weapon template (6014蔡文姬): without reference -> skipped; with reference -> dedicated weapon request (weapon: 1).
    assert.deepEqual([...firstGenerationSkippedWeapons(t6014, 'template', false)], ['dizi']);
    assert.deepEqual([...firstGenerationSkippedWeapons(t6014, 'free', false)], ['dizi']);
    assert.deepEqual(firstGenerationRequests(t6014, 1, false), { sheets: 1, weapon: 0, total: 1 });
    assert.deepEqual([...firstGenerationSkippedWeapons(t6014, 'template', true)], []);
    assert.deepEqual([...firstGenerationSkippedWeapons(t6014, 'free', true)], ['dizi']);
    assert.deepEqual(firstGenerationRequests(t6014, 1, true), { sheets: 1, weapon: 1, total: 2 });

    // 2. Protected non-rigid mesh weapon template (205张让): without reference -> skipped;
    //    with reference -> kept on sheet in 1:1 original mesh silhouette (`mesh_preserving_repaint`), weapon: 0!
    const skip205Template = firstGenerationSkippedWeapons(t205, 'template', false);
    const skip205Free = firstGenerationSkippedWeapons(t205, 'free', false);
    assert.deepEqual([...skip205Template], ['fuchen1']);
    assert.deepEqual([...skip205Free], ['fuchen1']);
    assert.deepEqual(firstGenerationRequests(t205, 1, false), { sheets: 1, weapon: 0, total: 1 });
    assert.equal(estimateFirstGenerationSheets(t205, 'template', skip205Template).flatMap((s) => s.slots).some((s) => s.regionName === 'fuchen1'), false);
    assert.deepEqual([...firstGenerationSkippedWeapons(t205, 'template', true)], []);
    assert.deepEqual([...firstGenerationSkippedWeapons(t205, 'free', true)], []);
    assert.deepEqual(firstGenerationRequests(t205, 1, true), { sheets: 1, weapon: 0, total: 1 });
    assert.equal(estimateFirstGenerationSheets(t205, 'free', new Set()).flatMap((s) => s.slots).some((s) => s.regionName === 'fuchen1'), true);

    // 3. Multi-part weapon template: skips all weapon regions without a weapon reference, never adds a dedicated weapon request.
    const skip216 = firstGenerationSkippedWeapons(t216, 'template', false);
    const expected216Weapons = classifyParts(t216).filter((p) => p.lane === 'weapon').map((p) => p.regionName);
    assert.ok(expected216Weapons.length >= 2, '216 has multi-part weapons');
    assert.deepEqual([...skip216].sort(), [...expected216Weapons].sort());
    assert.deepEqual(firstGenerationRequests(t216, 1, false), { sheets: 1, weapon: 0, total: 1 });
    assert.deepEqual(firstGenerationRequests(t216, 1, true), { sheets: 1, weapon: 0, total: 1 });
  },

  universalAntiFragmentationCutEdgeSeamRetreatConnectedSilhouetteAndLabelDisambiguation() {
    // 1. Universal fragmentation rejection applies to cloth chains too (no isClothChain bypass!) AND strips >4px detached minor islands.
    const makeOrigMask = (w, h) => new Uint8Array(w * h).fill(1);
    const twoIslandsCloth = createImage(80, 80);
    // Two substantial disconnected islands: 30x20 (600px) + 20x15 (300px) -> largest = 67% < 85%
    for (let y = 10; y < 30; y += 1) for (let x = 10; x < 40; x += 1) twoIslandsCloth.rgba.set([150, 70, 170, 255], (y * 80 + x) * 4);
    for (let y = 50; y < 65; y += 1) for (let x = 40; x < 60; x += 1) twoIslandsCloth.rgba.set([150, 70, 170, 255], (y * 80 + x) * 4);
    assert.equal(pruneFreePoseCutout(twoIslandsCloth, makeOrigMask(80, 80), 1200, { isClothChain: true }).keep, false, 'multi-island cloth chain is rejected');

    // Main piece (90%) + minor island (10%) separated by >8px (4px at 1x) -> minor island is stripped cleanly, main survives!
    const mainPlusFarMinor = createImage(100, 100);
    for (let y = 10; y < 50; y += 1) for (let x = 10; x < 50; x += 1) mainPlusFarMinor.rgba.set([120, 80, 160, 255], (y * 100 + x) * 4); // 1600px
    for (let y = 70; y < 82; y += 1) for (let x = 70; x < 84; x += 1) mainPlusFarMinor.rgba.set([120, 80, 160, 255], (y * 100 + x) * 4); // 168px (9.5%, gap >> 8px)
    const strippedRes = pruneFreePoseCutout(mainPlusFarMinor, makeOrigMask(100, 100), 2000, { isClothChain: true });
    assert.equal(strippedRes.keep, true, 'cohesive main piece survives after stripping distant minor island');
    assert.equal(mainPlusFarMinor.rgba[(75 * 100 + 75) * 4 + 3], 0, 'distant minor island > 4px (1x) stripped');
    assert.equal(mainPlusFarMinor.rgba[(30 * 100 + 30) * 4 + 3], 255, 'main island stays intact');

    // 2. Cut-edge classification + 2-tier rejection + seam retreat (ONLY along occlusion seams, NEVER natural outer contours!).
    // 2a. Box-rim chopped strip (hits left & right borders x=0..1 and x=w-2..w-1) -> boxRimCutShare >= 0.15 -> rejected!
    const rimChopped = createImage(40, 80);
    for (let y = 10; y < 70; y += 1) for (let x = 0; x < 40; x += 1) rimChopped.rgba.set([180, 120, 160, 255], (y * 40 + x) * 4);
    const rimMetrics = classifyFreeCutoutEdges(rimChopped);
    assert.ok(rimMetrics.boxRimCutShare >= 0.15, `boxRimCutShare=${rimMetrics.boxRimCutShare} >= 0.15`);
    assert.equal(shouldRejectCutoutEdges(rimMetrics, { isClothChain: false, isAnchor: false, aspect: 1.5, coverage: 0.9 }), true, 'box-rim chopped strip rejected');

    // 2b. Elongated cloth strip with heavy occlusion cut edge (>= 0.28) -> rejected!
    const occCloth = createImage(80, 160);
    const occClothMask = { width: 40, height: 80, bits: new Uint8Array(40 * 80) };
    for (let y = 20; y < 140; y += 1) for (let x = 20; x < 60; x += 1) occCloth.rgba.set([160, 90, 170, 255], (y * 80 + x) * 4);
    // Mark left edge occluded (entire 120px side -> ~38% of 320px perimeter).
    for (let y = 10; y < 70; y += 1) for (let x = 5; x < 10; x += 1) occClothMask.bits[y * 40 + x] = 1;
    const clothMetrics = classifyFreeCutoutEdges(occCloth, occClothMask);
    assert.ok(clothMetrics.occlusionCutShare >= 0.28, `cloth occlusionCutShare=${clothMetrics.occlusionCutShare} >= 0.28`);
    assert.equal(shouldRejectCutoutEdges(clothMetrics, { isClothChain: true, isAnchor: false, aspect: 2.5, coverage: 0.8 }), true, 'heavily cut cloth strip rejected');

    // 2b-ii. High-coverage intact unified-pose garment panel (e.g. front skirt >=55% visible, <25% occlusion cut)
    //        stays kept even when continuous adjacent dress fabric marks >40% boundary as tornCut.
    const unifiedPanelMetrics = {
      boundaryCount: 200,
      boxRimCutShare: 0,
      occlusionCutShare: 0.14,
      tornCutShare: 0.80,
      naturalShare: 0.06,
      occBoundarySeed: new Uint8Array(1),
    };
    assert.equal(
      shouldRejectCutoutEdges(unifiedPanelMetrics, { isClothChain: true, isAnchor: false, aspect: 2.4, coverage: 0.85 }),
      false,
      'high-coverage intact unified-pose garment panel is preserved instead of dropping to blank',
    );
    assert.equal(
      shouldRejectCutoutEdges(unifiedPanelMetrics, { isClothChain: true, isAnchor: false, aspect: 2.4, coverage: 0.35 }),
      true,
      'low-coverage torn elongated strip is still rejected',
    );

    // 2c. Localized occlusion seam retreat on a kept torso: erodes 8px (4px 1x) along occluded bottom seam, marks occludedMask=1,
    //     and leaves the natural top/side contours 100% razor sharp!
    const torso = createImage(120, 120);
    const torsoOcc = { width: 60, height: 60, bits: new Uint8Array(60 * 60) };
    const torsoAbs = { width: 60, height: 60, bits: new Uint8Array(60 * 60) };
    for (let y = 20; y < 80; y += 1) for (let x = 20; x < 100; x += 1) torso.rgba.set([220, 200, 190, 255], (y * 120 + x) * 4);
    for (let y = 40; y < 52; y += 1) for (let x = 10; x < 50; x += 1) torsoOcc.bits[y * 60 + x] = 1; // bottom occluded by belt!
    const torsoMetrics = classifyFreeCutoutEdges(torso, torsoOcc);
    assert.ok(torsoMetrics.occlusionCutShare > 0.2 && torsoMetrics.occlusionCutShare < 0.4, `torso occShare=${torsoMetrics.occlusionCutShare}`);
    assert.equal(shouldRejectCutoutEdges(torsoMetrics, { isClothChain: false, isAnchor: false, aspect: 1.0, coverage: 0.7 }), false, 'torso with localized belt seam passes tier A');
    const retreated = retreatCutEdges(torso, torsoOcc, torsoAbs, torsoMetrics.occBoundarySeed, 8, 400);
    assert.equal(retreated.keep, true, 'torso survives seam retreat cleanly');
    assert.ok(retreated.retreated > 400, `retreated seam band (${retreated.retreated}px)`);
    assert.equal(torso.rgba[(76 * 120 + 60) * 4 + 3], 0, 'RGB within 4px (8px at 2x) of occlusion seam is cleared');
    assert.equal(torsoOcc.bits[38 * 60 + 30], 1, 'retreated seam band is marked occludedMask=1 for faint guide fill');
    assert.equal(torso.rgba[(20 * 120 + 60) * 4 + 3], 255, 'natural outer top contour stays 100% sharp and untouched');
    assert.equal(torso.rgba[(40 * 120 + 20) * 4 + 3], 255, 'natural outer left contour stays 100% sharp and untouched');

    // 2d. Regression: progressive retreat step-down prevents pinching an intact hourglass/finger bridge into false rejection!
    const dumbbell = createImage(100, 100);
    const dbOcc = { width: 50, height: 50, bits: new Uint8Array(50 * 50) };
    const dbAbs = { width: 50, height: 50, bits: new Uint8Array(50 * 50) };
    // Two 28x32 lobes connected by a 6px-tall (3px at 1x) bridge right next to a small occluded patch on top of the bridge!
    for (let y = 20; y < 52; y += 1) for (let x = 14; x < 42; x += 1) dumbbell.rgba.set([180, 140, 120, 255], (y * 100 + x) * 4);
    for (let y = 20; y < 52; y += 1) for (let x = 58; x < 86; x += 1) dumbbell.rgba.set([180, 140, 120, 255], (y * 100 + x) * 4);
    for (let y = 32; y < 38; y += 1) for (let x = 42; x < 58; x += 1) dumbbell.rgba.set([180, 140, 120, 255], (y * 100 + x) * 4);
    for (let y = 12; y < 16; y += 1) for (let x = 21; x < 29; x += 1) dbOcc.bits[y * 50 + x] = 1; // directly above bridge at y=24..32 (2x)
    const dbMetrics = classifyFreeCutoutEdges(dumbbell, dbOcc);
    // At full r=8 (4px 1x), the 6px bridge would be pinched completely; progressive step-down to r=4/2 keeps the single piece intact!
    const dbRetreated = retreatCutEdges(dumbbell, dbOcc, dbAbs, dbMetrics.occBoundarySeed, 8, 400, { allowZeroFallback: true });
    assert.equal(dbRetreated.keep, true, 'progressive retreat step-down preserves intact narrow-bridge part instead of false rejection');
    assert.ok(dbRetreated.retreated > 0, 'stepped-down retreat still softens occlusion boundary when possible');
    assert.equal(dumbbell.rgba[(37 * 100 + 50) * 4 + 3], 255, 'bridge bottom remains connected after stepped-down retreat');

    // 3. Connected faint silhouette protection: absentMask punching through middle of a 1-piece part or wiping >50% is ignored!
    const bgHex = '#21d9d9';
    const bg = parseHexColor(bgHex);
    const ribbonOrig = createImage(60, 100);
    for (let y = 10; y < 90; y += 1) for (let x = 22; x < 38; x += 1) ribbonOrig.rgba.set([140, 80, 170, 255], (y * 60 + x) * 4);
    const middleHole = { width: 60, height: 100, bits: new Uint8Array(60 * 100) };
    for (let y = 45; y < 55; y += 1) for (let x = 20; x < 40; x += 1) middleHole.bits[y * 60 + x] = 1; // splits 1 piece into 2!
    assert.equal(canApplyAbsentMask(ribbonOrig, middleHole), false, 'splitting middle absentMask rejected');
    const intactPh = renderFreePlaceholder(ribbonOrig, bgHex, middleHole, true);
    assert.equal(intactPh.rgba[(50 * 60 + 30) * 4 + 3], 255, 'bridge pixel kept so faint silhouette stays 1 unbroken piece');
    const wipe70 = { width: 60, height: 100, bits: new Uint8Array(60 * 100) };
    for (let y = 10; y < 70; y += 1) for (let x = 20; x < 40; x += 1) wipe70.bits[y * 60 + x] = 1; // wipes 75% (>50%)
    assert.equal(canApplyAbsentMask(ribbonOrig, wipe70), false, '>50% area wipe absentMask rejected');
    const intactPh2 = renderFreePlaceholder(ribbonOrig, bgHex, wipe70, true);
    assert.equal(intactPh2.rgba[(30 * 60 + 30) * 4 + 3], 255, 'wiped >50% guide kept intact');

    // 4. Universal spatial disambiguation for duplicate slot labels on arbitrary custom uploaded template (zero template-ID hardcoding!).
    const customTmpl = {
      templateId: 'custom:arbitrary-upload-xyz',
      custom: {
        faces: 'right',
        kinds: {
          skirt_a: 'body', skirt_b: 'body', skirt_c: 'body', skirt_alt1: 'body', skirt_alt2: 'body',
          youxiu_left: 'body', youxiu_right: 'body',
          ribbon_top: 'body', ribbon_bot: 'body', ribbon_alt: 'body',
          custom_pin: 'body', torso_main: 'body',
        },
        labels: { custom_pin: 'MY PIN' },
      },
    };
    const customParts = Object.keys(customTmpl.custom.kinds).map((regionName) => ({ regionName, lane: 'character' }));
    const customHints = new Map([
      ['skirt_a', { nx: -0.25, ny: 0.76 }],
      ['skirt_b', { nx: 0.01, ny: 0.78 }],
      ['skirt_c', { nx: 0.28, ny: 0.75 }],
      ['youxiu_left', { nx: -0.24, ny: 0.62 }],
      ['youxiu_right', { nx: 0.26, ny: 0.63 }],
      ['ribbon_top', { nx: 0.22, ny: 0.42 }],
      ['ribbon_bot', { nx: 0.24, ny: 0.72 }],
      ['custom_pin', { nx: 0, ny: 0.3 }],
      ['torso_main', { nx: 0, ny: 0.45 }],
    ]);
    const disamb = buildSlotLabels(customTmpl, customParts, customHints);
    const values = [...disamb.values()];
    assert.equal(new Set(values).size, values.length, `zero duplicate labels (${values.join(', ')})`);
    assert.ok(values.every((v) => v.length >= 1 && v.length <= 12 && /^[A-Z0-9 /()-]+$/u.test(v)), `all labels <=12 uppercase ASCII (${values.join(', ')})`);
    assert.equal(disamb.get('custom_pin'), 'MY PIN', 'explicit custom label preserved');
    assert.equal(disamb.get('torso_main'), 'TORSO', 'unique label preserved');
    assert.equal(disamb.get('skirt_a'), 'L SKIRT');
    assert.equal(disamb.get('skirt_b'), 'CTR SKIRT');
    assert.equal(disamb.get('skirt_c'), 'R SKIRT');
    assert.equal(disamb.get('skirt_alt1'), 'SKIRT ALT 1');
    assert.equal(disamb.get('skirt_alt2'), 'SKIRT ALT 2');
    // Two slots both raw-named `youxiu` (R SLEEVE) on opposite screen sides get contradictory side stripped -> L SLEEVE / R SLEEVE!
    assert.equal(disamb.get('youxiu_left'), 'L SLEEVE');
    assert.equal(disamb.get('youxiu_right'), 'R SLEEVE');
    // Same-side vertical pair gets UP / LOW + non-idle gets ALT!
    assert.equal(disamb.get('ribbon_top'), 'RIBBON UP');
    assert.equal(disamb.get('ribbon_bot'), 'RIBBON LOW');
    assert.equal(disamb.get('ribbon_alt'), 'RIBBON ALT');

    // Regression: CTR prefix compacts cleanly to C instead of truncating core words mid-word when exceeding 12 chars!
    const compactTmpl = {
      templateId: 'custom:ctr-compact-check',
      custom: {
        faces: 'right',
        kinds: {
          shenti_l: 'body', shenti_c1: 'body', shenti_c2: 'body', shenti_r: 'body',
          pad_a: 'body', pad_b: 'body', pad_c: 'body',
        },
      },
    };
    const compactParts = Object.keys(compactTmpl.custom.kinds).map((regionName) => ({ regionName, lane: 'character' }));
    const compactHints = new Map([
      ['shenti_l', { nx: -0.25, ny: 0.45 }],
      ['shenti_c1', { nx: 0.0, ny: 0.35 }],
      ['shenti_c2', { nx: 0.02, ny: 0.62 }],
      ['shenti_r', { nx: 0.25, ny: 0.45 }],
      // All 3 opaque parts sit on the left shoulder band (initial label L ARM/SHLDR, spanX=0.22 >= 0.16 -> L / C / R ARM/SHLDR).
      ['pad_a', { nx: -0.38, ny: 0.48 }],
      ['pad_b', { nx: -0.26, ny: 0.48 }],
      ['pad_c', { nx: -0.16, ny: 0.48 }],
    ]);
    const compactLabels = buildSlotLabels(compactTmpl, compactParts, compactHints);
    assert.equal(compactLabels.get('shenti_c1'), 'CTR TORSO UP', '12-char CTR TORSO UP fits without compaction');
    assert.equal(compactLabels.get('shenti_c2'), 'C TORSO LOW', '13-char CTR TORSO LOW compacts CTR -> C cleanly instead of CTR TORS LOW');
    assert.equal(compactLabels.get('pad_b'), 'C ARM/SHLDR', '13-char CTR ARM/SHLDR compacts CTR -> C cleanly without truncating core');

    // 5. Free-sheet prompt reinforces single unbroken closed-contour pieces while staying well under 4000-char limit,
    //    and FOREARM + SLEEVE pairing emits sleeve/cuff anti-duplication guidance.
    const sleevePairNote = freeSheetSlotNote({
      sheetIndex: 0, width: 1024, height: 1536, scale: 1, backgroundColor: '#21d9d9', detailLossWarning: false,
      slots: [
        { regionName: 'youxiaobi', x: 0, y: 0, width: 80, height: 80, label: 'R FOREARM' },
        { regionName: 'youxiu3', x: 100, y: 0, width: 120, height: 90, label: 'R SLEEVE' },
        { regionName: 'youshou', x: 240, y: 0, width: 50, height: 50, label: 'R HAND' },
      ],
    });
    assert.match(sleevePairNote, /FOREARM（小臂）槽位仅绘制手臂主体，SLEEVE（垂袖）槽位仅绘制下垂袖摆/u);
    const promptCheck = compileWorkflowPrompt({
      outputKind: 'reskin-sheet-free',
      references: [
        { imageId: 's', version: 'v1', sha256: 'x', sourceKind: 'composed', roles: ['reskin-parts-sheet'] },
        { imageId: 'p', version: 'v1', sha256: 'z', sourceKind: 'generated', roles: ['reskin-pose-image'] },
        { imageId: 'd', version: 'v1', sha256: 'y', sourceKind: 'generated', roles: ['reskin-design-sheet'] },
        { imageId: 'r', version: 'v1', sha256: 'w', sourceKind: 'uploaded', roles: ['reskin-part-reference'] },
      ],
      userPrompt: sleevePairNote,
      correctionPrompt: '',
      richness: 'standard',
      handheldScope: 'include',
      parameters: { size: '1024x1536', background: 'solid', backgroundColor: '#21d9d9', quality: 'auto' },
      ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
    });
    assert.match(promptCheck, /不断裂的闭合轮廓/u);
    assert.ok(promptCheck.length + 800 <= 4000, `4-ref prompt under 4000 budget (${promptCheck.length})`);

    // 6. Joint-anchor & core-limb joint-connection protection + onHead duplicate auto-hiding (universal across templates):
    //    - Shifted/partially-empty hand anchor (`youshou`) falls back to clean unbroken faint guide with zero absentMask erasure!
    //    - Core forearm (`youxiaobi`) with >20% empty wrist pixels converts them to occludedMask faint guide instead of severing the wrist!
    //    - Extra head-bone ornaments already absorbed into HEAD (`toufa4` forehead lock) are auto-hidden cleanly.
    const t217 = loadDistTemplate('217双刀兵');
    const skel217 = t217.readBytes(t217.runtime.skeletonPath);
    const doc217 = readSkel(skel217);
    const orig217 = t217.loadOriginals();
    let p217 = null;
    const all217 = new Map(t217.runtime.parts.map((p) => [p.regionName, orig217.get(p.regionName) ?? extractOriginalPart(p217 ??= t217.loadPagePma(), p.region)]));
    const frame217 = renderIdle(skel217, all217, { hiddenSlots: weaponSlots(t217.template, doc217) });
    const boxes217 = new Map();
    for (const part of classifyParts(t217.template)) {
      if (part.lane !== 'character' || !isFreeShapeCandidate(t217.template, part.regionName) || !partUses(doc217, part.regionName).length) continue;
      boxes217.set(part.regionName, freePlacement({ width: part.region.originalWidth, height: part.region.originalHeight }));
    }
    const bg217 = [33, 217, 33];
    const youshouSlot = partUses(doc217, 'youshou')[0].slot + 1;
    const youxiaobiSlot = partUses(doc217, 'youxiaobi')[0].slot + 1;
    // Simulate a slightly shifted/narrowed raised hand + forearm wrist end (erase upper 40% of youshou & upper 35% of youxiaobi).
    let yMinHand = 1024, yMaxHand = -1, yMinArm = 1024, yMaxArm = -1;
    for (let y = 0; y < 1024; y += 1) for (let x = 0; x < 1024; x += 1) {
      const s = frame217.slotAt[y * 1024 + x];
      if (s === youshouSlot) { if (y < yMinHand) yMinHand = y; if (y > yMaxHand) yMaxHand = y; }
      if (s === youxiaobiSlot) { if (y < yMinArm) yMinArm = y; if (y > yMaxArm) yMaxArm = y; }
    }
    const shiftedLimbPose = makeImage(1024, 1024, (x, y) => {
      const at = (y * 1024 + x) * 4;
      if (frame217.guide.rgba[at + 3] < 128) return [...bg217, 255];
      const s = frame217.slotAt[y * 1024 + x];
      if (s === youshouSlot && y < yMinHand + 0.45 * (yMaxHand - yMinHand)) return [...bg217, 255];
      if (s === youxiaobiSlot && y < yMinArm + 0.35 * (yMaxArm - yMinArm)) return [...bg217, 255];
      return [frame217.guide.rgba[at + 2], Math.min(frame217.guide.rgba[at + 1], 160), frame217.guide.rgba[at], 255];
    });
    const limbExt = extractFreePartsFromPose({ template: t217.template, doc: doc217, frame: frame217, pose: shiftedLimbPose, originals: all217 }, boxes217);
    assert.equal(limbExt.matched, true);
    assert.equal(limbExt.parts.has('youshou'), false, 'partially missing/shifted hand anchor falls back to unbroken faint guide');
    assert.equal(limbExt.absentMasks.get('youshou').bits.includes(1), false, 'joint anchor hand never gets erased by absentMask');
    assert.equal(limbExt.absentMasks.get('youxiaobi').bits.includes(1), false, 'core forearm with >20% missing wrist converts absent pixels to occluded guide');
    assert.equal(limbExt.occludedMasks.get('youxiaobi').bits.includes(1), true, 'core forearm preserves missing wrist end as occluded faint guide');

    // On a template with head-bone extra slots (`6013孙尚香` or `6020貂蝉`), head-covered forehead/tassel slots are auto-hidden
    // when HEAD is extracted cleanly from the pose image.
    const t6020 = loadDistTemplate('6020貂蝉');
    const skel6020 = t6020.readBytes(t6020.runtime.skeletonPath);
    const doc6020 = readSkel(skel6020);
    const orig6020 = t6020.loadOriginals();
    let p6020 = null;
    const all6020 = new Map(t6020.runtime.parts.map((p) => [p.regionName, orig6020.get(p.regionName) ?? extractOriginalPart(p6020 ??= t6020.loadPagePma(), p.region)]));
    const frame6020 = renderIdle(skel6020, all6020, { hiddenSlots: weaponSlots(t6020.template, doc6020) });
    const boxes6020 = new Map();
    for (const part of classifyParts(t6020.template)) {
      if (part.lane !== 'character' || !isFreeShapeCandidate(t6020.template, part.regionName) || !partUses(doc6020, part.regionName).length) continue;
      boxes6020.set(part.regionName, freePlacement({ width: part.region.originalWidth, height: part.region.originalHeight }));
    }
    const pose6020 = makeImage(1024, 1024, (x, y) => {
      const at = (y * 1024 + x) * 4;
      if (frame6020.guide.rgba[at + 3] < 128) return [...bg217, 255];
      return [frame6020.guide.rgba[at + 2], Math.min(frame6020.guide.rgba[at + 1], 160), frame6020.guide.rgba[at], 255];
    });
    const ext6020 = extractFreePartsFromPose({ template: t6020.template, doc: doc6020, frame: frame6020, pose: pose6020, originals: all6020 }, boxes6020);
    assert.equal(ext6020.matched, true);
    for (const headExtra of ['toufa4', 'toufa2', 'toufa1', 'sansha1', 'sansha5', 'houfa1_b', 'tuofa']) {
      assert.equal(ext6020.absentRegions.has(headExtra), true, `head-bone child slot ${headExtra} already absorbed into HEAD is auto-hidden`);
    }
    assert.equal(ext6020.absentRegions.has('youshou'), false, 'core hand anchor is never marked absent');
    assert.equal(ext6020.absentRegions.has('shenti'), false, 'core torso is never marked absent');
  },

  belowChinLongHairIsolationRoutesToBackHairAndEnclosedPocketDrops() {
    // 1. Below-chin long-hair isolation: dark-brown hair draping from head sides over/outside sleeves
    // routes cleanly to `BACK HAIR` (`00z_56`) without polluting `R SLEEVE` (`00z_44`).
    const t506 = loadDistTemplate('506魔神张角');
    const skel506 = t506.readBytes(t506.runtime.skeletonPath);
    const doc506 = readSkel(skel506);
    const orig506 = t506.loadOriginals();
    let page506 = null;
    const all506 = new Map(t506.runtime.parts.map((p) => [p.regionName, orig506.get(p.regionName) ?? extractOriginalPart(page506 ??= t506.loadPagePma(), p.region)]));
    const frame506 = renderIdle(skel506, all506, { hiddenSlots: weaponSlots(t506.template, doc506) });
    const headSlot = partUses(doc506, 'bu_0')[0].slot + 1;
    const rSleeveSlot = partUses(doc506, '00z_44')[0].slot + 1;
    const backHairSlot = partUses(doc506, '00z_56')[0].slot + 1;
    let hMinX = 1024, hMaxX = 0, hMinY = 1024, hMaxY = 0;
    let rsMaxX = 0, rsMinY = 1024, rsMaxY = 0;
    for (let y = 0; y < 1024; y += 1) for (let x = 0; x < 1024; x += 1) {
      const s = frame506.slotAt[y * 1024 + x];
      if (s === headSlot) { hMinX = Math.min(hMinX, x); hMaxX = Math.max(hMaxX, x); hMinY = Math.min(hMinY, y); hMaxY = Math.max(hMaxY, y); }
      if (s === rSleeveSlot) { rsMaxX = Math.max(rsMaxX, x); rsMinY = Math.min(rsMinY, y); rsMaxY = Math.max(rsMaxY, y); }
    }
    const hCx = (hMinX + hMaxX) / 2;
    const hW = Math.max(1, hMaxX - hMinX + 1);
    const hairRgb = [68, 44, 34];
    const robeRgb = [50, 95, 210];
    const skinRgb = [235, 210, 198];
    const bgGreen = [33, 217, 33];
    const poseHair = makeImage(1024, 1024, (x, y) => {
      const at = (y * 1024 + x) * 4;
      // Add an external hanging dark-brown lock next to right head edge extending behind/outside R SLEEVE.
      const inOuterHairStream = (
        x >= Math.round(hCx + 0.25 * hW) && x <= Math.min(1020, rsMaxX + 26)
        && y >= Math.round(hMinY + 0.55 * (hMaxY - hMinY)) && y <= Math.min(1020, Math.round(rsMinY + 0.85 * (rsMaxY - rsMinY)))
        && (frame506.slotAt[y * 1024 + x] === 0 || frame506.slotAt[y * 1024 + x] === backHairSlot)
      );
      if (inOuterHairStream) return [...hairRgb, 255];
      if (frame506.guide.rgba[at + 3] < 128) return [...bgGreen, 255];
      const s = frame506.slotAt[y * 1024 + x];
      if (s === headSlot) {
        return Math.abs(x - hCx) >= 0.22 * hW ? [...hairRgb, 255] : [...skinRgb, 255];
      }
      if (s === backHairSlot) return [...hairRgb, 255];
      return [...robeRgb, 255];
    });
    const placements506 = new Map();
    for (const p of classifyParts(t506.template)) {
      if (p.lane === 'character') placements506.set(p.regionName, freePlacement(p.region));
    }
    const dec = decomposePoseToTemplateParts({
      template: t506.template, doc: doc506, frame: frame506, pose: poseHair, templateOriginals: all506, placements: placements506,
    });
    assert.equal(dec.matched, true, 'synthetic long-hair 506 pose aligns cleanly');
    const decRSleeve = dec.decomposedParts.get('00z_44');
    assert.ok(decRSleeve, '00z_44 R SLEEVE decomposed');
    let brownPixelsInRSleeve = 0;
    for (let i = 0; i < decRSleeve.width * decRSleeve.height; i += 1) {
      if (decRSleeve.rgba[i * 4 + 3] >= 128 && channelDistance(decRSleeve.rgba, i * 4, hairRgb) < 18) brownPixelsInRSleeve += 1;
    }
    assert.equal(brownPixelsInRSleeve, 0, 'R SLEEVE absorbs zero dark-brown below-chin hair pixels');

    // 2. Enclosed thin magenta background pocket (inside AA halo) is keyed out while enclosed jewel at dist=45 stays solid.
    const slotBg = [255, 0, 255];
    const slotImg = createImage(120, 120, [...slotBg, 255]);
    const expectedSlot = createImage(60, 60);
    for (let y = 12; y < 88; y += 1) for (let x = 12; x < 88; x += 1) {
      const distRim = Math.hypot(x - 36, y - 48);
      if (distRim < 2.2) slotImg.rgba.set([248, 8, 248, 255], (y * 120 + x) * 4);
      else if (distRim < 4.4) slotImg.rgba.set([180, 35, 180, 255], (y * 120 + x) * 4);
      else if (Math.hypot(x - 66, y - 48) < 3.5) slotImg.rgba.set([210, 45, 210, 255], (y * 120 + x) * 4);
      else slotImg.rgba.set([72, 48, 42, 255], (y * 120 + x) * 4);
    }
    for (let y = 6; y < 44; y += 1) for (let x = 6; x < 44; x += 1) {
      expectedSlot.rgba.set([72, 48, 42, 255], (y * 60 + x) * 4);
    }
    const freeCut = cutFreePart({ regionName: 'houfa', x: 10, y: 10, width: 80, height: 80 }, slotImg, slotBg, expectedSlot);
    const pocketAlpha = freeCut.image.rgba[(Math.round((48 - 10) * 60 / 80) * 60 + Math.round((36 - 10) * 60 / 80)) * 4 + 3];
    const jewelAlpha = freeCut.image.rgba[(Math.round((48 - 10) * 60 / 80) * 60 + Math.round((66 - 10) * 60 / 80)) * 4 + 3];
    assert.ok(pocketAlpha < 128, `enclosed chroma pocket removed (alpha=${pocketAlpha})`);
    assert.equal(jewelAlpha, 255, 'enclosed jewel at dist=45 preserved at alpha=255');
  },

  leakedLabelStripAndBrokenFreeSheetGuardProtectAgainstModelDrift() {
    // 1. Leaked dark-pill + white-ink text label (e.g. `BK SKIRT A1` / `ALT R SHIN`) drifting into bottom rim band
    //    is cleanly stripped by `cutFreePart` while main artwork in center stays 100% solid.
    const bgHex = '#2121d9';
    const bg = parseHexColor(bgHex);
    const sheet = createImage(320, 320, [...bg, 255]);
    // Main crimson garment artwork in upper/mid slot (y=28..185)
    for (let y = 28; y < 185; y += 1) {
      for (let x = 50; x < 240; x += 1) {
        sheet.rgba.set([185, 58, 44, 255], (y * 320 + x) * 4);
      }
    }
    // Simulated drifted printed label pill (`ALT R SHIN`) inside bottom rim band (y=248..274, tinted dark pill + white bitmap glyphs)
    for (let y = 248; y < 274; y += 1) {
      for (let x = 40; x < 220; x += 1) {
        const isLetter = y >= 253 && y <= 268 && ((x - 46) % 14 < 8) && ((x + y) % 3 !== 0);
        sheet.rgba.set(isLetter ? [242, 244, 248, 255] : [36, 42, 74, 255], (y * 320 + x) * 4);
      }
    }
    const expected = createImage(100, 100);
    for (let y = 10; y < 60; y += 1) for (let x = 15; x < 75; x += 1) expected.rgba.set([185, 58, 44, 255], (y * 100 + x) * 4);
    const cut = cutFreePart({ regionName: 'z_youxiabai1', x: 10, y: 10, width: 300, height: 300 }, sheet, bg, expected);
    assert.equal(cut.detail.rgba[(100 * 300 + 130) * 4 + 3], 255, 'main crimson artwork preserved');
    let leakedLabelOpaque = 0;
    for (let y = 232; y < 290; y += 1) {
      for (let x = 0; x < 300; x += 1) {
        if (cut.detail.rgba[(y * 300 + x) * 4 + 3] > 128) leakedLabelOpaque += 1;
      }
    }
    assert.equal(leakedLabelOpaque, 0, 'leaked printed label banner in bottom rim band stripped to 0 alpha');

    // 2. Majority-clipped/blank free-shape sheet (e.g. model ignored layout and rearranged rows) flags ALL slots suspect.
    const plan = {
      sheetIndex: 0,
      width: 512,
      height: 512,
      scale: 1,
      backgroundColor: bgHex,
      labelBand: LABEL_BAND_PX,
      detailLossWarning: false,
      slots: [
        { regionName: 'a', x: 24, y: 50, width: 100, height: 100 },
        { regionName: 'b', x: 148, y: 50, width: 100, height: 100 },
        { regionName: 'c', x: 24, y: 200, width: 100, height: 100 },
        { regionName: 'd', x: 148, y: 200, width: 100, height: 100 },
      ],
    };
    const scrambled = createImage(512, 512, [...bg, 255]);
    // Only slot `a` has a valid centered box; `b`, `c`, `d` are empty/clipped (>50% suspect).
    for (let y = 70; y < 130; y += 1) for (let x = 44; x < 104; x += 1) scrambled.rgba.set([190, 90, 60, 255], (y * 512 + x) * 4);
    const origMap = new Map(plan.slots.map((s) => [s.regionName, paintedBox(100, 100, [190, 90, 60, 255])]));
    const freeMap = new Map(plan.slots.map((s) => [s.regionName, { width: 100, height: 100, offsetX: 0, offsetY: 0 }]));
    const cutRes = cutRequest(plan, scrambled, origMap, new Map(), new Map(), freeMap);
    assert.equal(cutRes.parts.every((p) => p.suspect), true, 'majority-broken free-mode sheet flags all slots suspect');
  },
});
