#!/usr/bin/env node
// End-to-End Closed-Loop Runner Verification Suite (`runner.ts` + `autoAdvance.ts` + `localWorkflowGenerationHost.mjs`)
// Exercises the ACTUAL `runner.ts` state machine across:
//   1. Step-by-step confirmation (`prepareReskinRun` -> `generateDesign` -> `acceptDesign` -> `drawPose` -> `acceptPose`
//      -> `generateReskinRun` -> `loadReskinRunView` -> `hideReskinPart` -> `undoReskinRepaint` -> `exportReskinRunZip`)
//      with real ONNX neural matting (`isnet-general-quant8.onnx`) on Neutral Studio Gray (`#808080` / `#d4d6da`);
//   2. Live Provider Host execution (`fake: false`) via `executeAutoAdvancePipeline` + `createLocalWorkflowGenerationHost`,
//      verifying exact Host reference-shape & prompt validation for `'reskin-design'`, `'reskin-pose-master'`,
//      `'reskin-appendages'`, and `'reskin-paperdoll'` (`4..5` total requests), `qaReport.ok === true`, and Option-B
//      single-skin 2x `.spine` editor bundle export (`images/*.png`, `参考图/`, `[REF_同姿势母版]`).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unzipSync } from '../.toolchain/npm-workspace/node_modules/fflate/esm/index.mjs';
import { createNodeOnnxProbabilityPredictor } from './host-modules/nodeOnnxMatting.mjs';
import { createLocalWorkflowGenerationHost } from './host-modules/localWorkflowGenerationHost.mjs';
import { codeRoot, loadDistTemplate, readDistCatalog, runTests } from './reskin-test-lib.mjs';

const fflateUrl = pathToFileURL(
  path.resolve(codeRoot, '.toolchain/npm-workspace/node_modules/fflate/esm/index.mjs'),
).href;

// Minimal virtual ESM shims for browser-only leaf dependencies (IndexedDB Dexie, Pixi WebGL, fetch-based template loader)
// so Node 24 executes the exact unmodified `src/modules/reskin/runner.ts` module!
const memRuns = new Map();
const memBlobs = new Map();
globalThis.__RESKIN_TEST_STORAGE__ = { memRuns, memBlobs };

const catalogTemplates = readDistCatalog().templates;
const loadedByTemplateId = new Map();
function getLoadedTemplate(templateId) {
  let entry = loadedByTemplateId.get(templateId);
  if (!entry) {
    entry = loadDistTemplate(templateId);
    loadedByTemplateId.set(templateId, entry);
  }
  return entry;
}
globalThis.__RESKIN_TEST_TEMPLATES__ = {
  catalogTemplates,
  getLoadedTemplate,
};

function dataModuleUrl(jsSource) {
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(jsSource)}`;
}

const storageShimUrl = dataModuleUrl(`
import { normalizeRun } from ${JSON.stringify(pathToFileURL(path.resolve(codeRoot, 'src/modules/reskin/core/revisions.ts')).href)};
const { memRuns, memBlobs } = globalThis.__RESKIN_TEST_STORAGE__;
export const blobKey = {
  reference: (runId) => \`\${runId}:reference\`,
  referenceThumb: (runId) => \`\${runId}:reference-thumb\`,
  weaponReference: (runId) => \`\${runId}:weapon-reference\`,
  guide: (runId) => \`\${runId}:guide\`,
  guideNoWeapon: (runId) => \`\${runId}:guide-no-weapon\`,
  widened: (runId, regionName) => \`\${runId}:widened:\${regionName}\`,
  picture: (runId, regionName) => \`\${runId}:picture:\${regionName}\`,
  poseHead: (runId, index) => \`\${runId}:pose-head:\${index}\`,
  sheet: (runId, index) => \`\${runId}:sheet:\${index}\`,
  result: (runId, index) => \`\${runId}:result:\${index}\`,
  exploded: (runId, index) => \`\${runId}:exploded:\${index}\`,
  version: (runId, requestIndex, regionName) => \`\${runId}:version:\${requestIndex}:\${regionName}\`,
  upload: (runId, index) => \`\${runId}:upload:\${index}\`,
  page: (runId) => \`\${runId}:page\`,
  skeleton: (runId) => \`\${runId}:skeleton\`,
  atlas: (runId) => \`\${runId}:atlas\`,
  pageAt: (runId, index) => \`\${runId}:page:\${index}\`,
  part: (runId, regionName) => \`\${runId}:part:\${regionName}\`,
  manifest: (runId) => \`\${runId}:manifest\`,
};
export async function saveRun(record) { memRuns.set(record.runId, structuredClone(record)); }
export async function saveRunWith(record, blobs) {
  for (const [key, blob] of blobs) {
    if (blob) memBlobs.set(key, blob);
    else memBlobs.delete(key);
  }
  memRuns.set(record.runId, structuredClone(record));
}
export async function getRun(runId) {
  const r = memRuns.get(runId);
  return r ? normalizeRun(structuredClone(r)) : undefined;
}
export async function listRuns() {
  return [...memRuns.values()]
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .map((r) => normalizeRun(structuredClone(r)));
}
export async function deleteRun(runId) {
  memRuns.delete(runId);
  for (const k of [...memBlobs.keys()]) {
    if (k.startsWith(\`\${runId}:\`)) memBlobs.delete(k);
  }
}
export async function putBlob(key, blob) { memBlobs.set(key, blob); }
export async function getBlob(key) { return memBlobs.get(key); }
export async function deleteBlob(key) { memBlobs.delete(key); }
export async function listBlobKeys(runId) {
  return [...memBlobs.keys()].filter((k) => k.startsWith(\`\${runId}:\`));
}
export async function getRunThumbnails(runIds) {
  const out = {};
  for (const id of runIds) {
    const b = memBlobs.get(blobKey.referenceThumb(id)) ?? memBlobs.get(blobKey.reference(id));
    if (b) out[id] = b;
  }
  return out;
}
`);

const templateFilesShimUrl = dataModuleUrl(`
import { decodeBrowserRgbaPng } from ${JSON.stringify(pathToFileURL(path.resolve(codeRoot, 'src/modules/image-processing/browserPngCodec.ts')).href)};
import { classifyParts } from ${JSON.stringify(pathToFileURL(path.resolve(codeRoot, 'src/modules/reskin/core/classify.ts')).href)};
const { getLoadedTemplate } = globalThis.__RESKIN_TEST_TEMPLATES__;
export function decodePng(bytes) {
  const decoded = decodeBrowserRgbaPng(bytes);
  return { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba.buffer, decoded.rgba.byteOffset, decoded.rgba.byteLength) };
}
const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
export async function loadTemplateSpineFiles(template) {
  const loaded = getLoadedTemplate(template.templateId);
  const runtime = template.runtimeSets[0];
  return {
    skeletonName: baseName(runtime.skeletonPath),
    skeletonBytes: loaded.readBytes(runtime.skeletonPath),
    atlasName: baseName(runtime.atlasPath),
    atlasText: new TextDecoder().decode(loaded.readBytes(runtime.atlasPath)),
    pageName: runtime.pages[0].pageName,
  };
}
export async function loadTemplateForReskin(template) {
  const loaded = getLoadedTemplate(template.templateId);
  const runtime = template.runtimeSets[0];
  const pagePma = loaded.decode(runtime.pages[0].relativePath, 'associated');
  const originals = new Map();
  for (const part of classifyParts(template)) {
    if (part.lane !== 'character' && part.lane !== 'weapon') continue;
    if (!part.originalRelativePath) { originals.set(part.regionName, null); continue; }
    const img = loaded.decode(part.originalRelativePath, 'straight');
    originals.set(part.regionName, img.width === part.region.originalWidth && img.height === part.region.originalHeight ? img : null);
  }
  return {
    pagePma,
    originals,
    pageName: runtime.pages[0].pageName,
    skeletonName: baseName(runtime.skeletonPath),
    skeletonBytes: loaded.readBytes(runtime.skeletonPath),
    atlasName: baseName(runtime.atlasPath),
    atlasText: new TextDecoder().decode(loaded.readBytes(runtime.atlasPath)),
  };
}
`);

const templateLibraryShimUrl = dataModuleUrl(`
const { catalogTemplates } = globalThis.__RESKIN_TEST_TEMPLATES__;
export async function findCurrentTemplate(templateId) {
  return catalogTemplates.find((t) => t.templateId === templateId) ?? null;
}
export async function findRunTemplate(templateId, version) {
  return catalogTemplates.find((t) => t.templateId === templateId && (!version || t.version === version)) ?? null;
}
`);

const browserImageInputShimUrl = dataModuleUrl(`
import { decodeBrowserRgbaPng, encodeBrowserRgbaPng } from ${JSON.stringify(pathToFileURL(path.resolve(codeRoot, 'src/modules/image-processing/browserPngCodec.ts')).href)};
import { resizeRgba } from ${JSON.stringify(pathToFileURL(path.resolve(codeRoot, 'src/modules/reskin/core/resample.ts')).href)};
export async function prepareImageInput(file, _name, options) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const decoded = decodeBrowserRgbaPng(bytes);
  let img = { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba.buffer, decoded.rgba.byteOffset, decoded.rgba.byteLength) };
  if (options?.copySize) {
    img = resizeRgba(img, options.copySize.width, options.copySize.height);
  }
  const pngBytes = encodeBrowserRgbaPng(img);
  return {
    kind: 'ready',
    originalSize: { width: decoded.width, height: decoded.height },
    working: {
      size: { width: img.width, height: img.height },
      png: new Blob([pngBytes], { type: 'image/png' }),
    },
  };
}
`);

const pixiShimUrl = dataModuleUrl(`
export class Renderer {
  constructor() { throw new Error('WEBGL_NOT_USED_IN_DUAL_DOMAIN_NODE_SMOKE'); }
}
export const RenderTexture = { create() { throw new Error('WEBGL_NOT_USED'); } };
`);

const noopCaptureShimUrl = dataModuleUrl(`
export async function captureSpineFrame() { throw new Error('WEBGL_CAPTURE_NOT_USED'); }
export async function captureSpineFrameWithSnapshot() { throw new Error('WEBGL_CAPTURE_NOT_USED'); }
`);

const staticRepoShimUrl = dataModuleUrl(`
export async function loadTemplateRuntime() { throw new Error('WEBGL_RUNTIME_NOT_USED'); }
`);

const vlmClientShimUrl = dataModuleUrl(`
export function readPreferredVlmModelId() { return ''; }
export function readVlmAutoReviewEnabled() { return false; }
export async function listVlmModelChoices() { return []; }
export async function requestVlmCrossStructureAudit() { return { ok: false, code: 'VLM_OFFLINE' }; }
export async function requestVlmSlotAlignment() { return { ok: false, code: 'VLM_OFFLINE' }; }
`);

const bindingManifestShimUrl = dataModuleUrl(`
export function reskinModelIssue(remoteModelId) {
  return remoteModelId ? null : 'MODEL_REQUIRED';
}
`);

const workflowGenShimUrl = dataModuleUrl(`
import crypto from 'node:crypto';
export const WORKFLOW_POLL_MS = 10;
export async function workflowBlobHash(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return 'sha256-' + crypto.createHash('sha256').update(bytes).digest('hex');
}
export async function prepareWorkflowGeneration() { throw new Error('NOT_MOCKED'); }
export async function startWorkflowGeneration() { throw new Error('NOT_MOCKED'); }
export async function getWorkflowGeneration() { throw new Error('NOT_MOCKED'); }
export async function getWorkflowGenerationBatch() { throw new Error('NOT_MOCKED'); }
export async function receiveWorkflowGeneration() { throw new Error('NOT_MOCKED'); }
export async function cancelWorkflowGeneration() { return false; }
`);

const reskinModuleRoot = path.resolve(codeRoot, 'src/modules/reskin');
const runnerShimByTarget = new Map([
  [path.resolve(codeRoot, 'src/modules/reskin/storage'), storageShimUrl],
  [path.resolve(codeRoot, 'src/modules/reskin/templateFiles'), templateFilesShimUrl],
  [path.resolve(codeRoot, 'src/modules/reskin/templateLibrary'), templateLibraryShimUrl],
  [path.resolve(codeRoot, 'src/modules/image-processing/browserImageInput'), browserImageInputShimUrl],
  [path.resolve(codeRoot, 'src/modules/frame-capture/browserCapture'), noopCaptureShimUrl],
  [path.resolve(codeRoot, 'src/modules/template-index/staticTemplateRepository'), staticRepoShimUrl],
  [path.resolve(codeRoot, 'src/modules/reskin/vlmClient'), vlmClientShimUrl],
  [path.resolve(codeRoot, 'src/domain/api-settings/dmxImageBindingManifest'), bindingManifestShimUrl],
  [path.resolve(codeRoot, 'src/modules/workflow-generation'), workflowGenShimUrl],
  [path.resolve(codeRoot, 'src/modules/workflow-generation/readScheduler'), workflowGenShimUrl],
]);

module.registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'fflate') return { url: fflateUrl, shortCircuit: true };
    if (specifier === 'pixi.js') return { url: pixiShimUrl, shortCircuit: true };
    const parentPath = context.parentURL?.startsWith('file:') ? fileURLToPath(context.parentURL) : '';
    const inReskinModule = parentPath === path.join(reskinModuleRoot, 'runner.ts')
      || parentPath.startsWith(`${path.join(reskinModuleRoot, 'runner')}${path.sep}`);
    if (inReskinModule && specifier.startsWith('.')) {
      const targetNoExt = path.resolve(path.dirname(parentPath), specifier).replace(/\.(?:tsx?|mjs|js)$/u, '');
      const shimUrl = runnerShimByTarget.get(targetNoExt);
      if (shimUrl) return { url: shimUrl, shortCircuit: true };
    }
    // Resolve extensionless relative `.ts` imports cleanly inside `src/`
    if (specifier.startsWith('.') && !path.extname(specifier) && parentPath) {
      const candidateTs = path.resolve(path.dirname(parentPath), `${specifier}.ts`);
      if (fs.existsSync(candidateTs)) {
        return { url: pathToFileURL(candidateTs).href, shortCircuit: true };
      }
      const candidateIndexTs = path.resolve(path.dirname(parentPath), specifier, 'index.ts');
      if (fs.existsSync(candidateIndexTs)) {
        return { url: pathToFileURL(candidateIndexTs).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
});

const { encodeBrowserRgbaPng, decodeBrowserRgbaPng } = await import('../src/modules/image-processing/browserPngCodec.ts');
const { extractOriginalPart } = await import('../src/modules/reskin/core/atlasPage.ts');
const { classifyParts } = await import('../src/modules/reskin/core/classify.ts');
const { isHead } = await import('../src/modules/reskin/core/bodyParts.ts');
const { analyzeHandTopology, gripHandRegionsFromTopology } = await import('../src/modules/reskin/core/handTopology.ts');
const { polishCutoutEdges } = await import('../src/modules/reskin/core/headPicture.ts');
const { alignHeadFacingToPose } = await import('../src/modules/reskin/core/headFit.ts');
const { channelDistance, createImage, parseHexColor } = await import('../src/modules/reskin/core/image.ts');
const { isNeutralStudioBackground } = await import('../src/modules/reskin/core/neuralMatting.ts');
const { fakeDesignSheet } = await import('../src/modules/reskin/core/designSheet.ts');
const { fakeRepaintFreeSheet, FREE_GUIDE_DISTANCE } = await import('../src/modules/reskin/core/freePart.ts');
const { computeRigViewport } = await import('../src/modules/reskin/core/mannequinGuide.ts');
const { fakePoseImage } = await import('../src/modules/reskin/core/poseImage.ts');
const { fakeRepaintWeapon } = await import('../src/modules/reskin/core/weaponImage.ts');
const { executeAutoAdvancePipeline } = await import('../src/modules/reskin/core/autoAdvance.ts');
const { resolveTemplateDnaForPlan } = await import('../src/modules/reskin/requestPlan.ts');
const { setNeuralProbabilityPredictor } = await import('../src/modules/reskin/mattingClient.ts');
const { prepareCrossStructurePoseStage } = await import('../src/modules/reskin/crossStructurePipeline.ts');
const { readSkel } = await import('../src/modules/reskin/skel/codec.ts');
const { compileWorkflowPrompt, STYLE_LOCK_PROMPT, WORKFLOW_REFERENCE_RULE_VERSION } = await import('../src/modules/workflow-generation/prompts.ts');
const runner = await import('../src/modules/reskin/runner.ts');

setNeuralProbabilityPredictor(createNodeOnnxProbabilityPredictor(codeRoot));

function makeCharacterPngBlob(rgb = [184, 54, 96]) {
  const img = createImage(160, 220, [0, 0, 0, 0]);
  for (let y = 20; y < 200; y += 1) {
    for (let x = 32; x < 128; x += 1) {
      img.rgba.set([...rgb, 255], (y * 160 + x) * 4);
    }
  }
  return new Blob([encodeBrowserRgbaPng(img)], { type: 'image/png' });
}

function makeWeaponPngBlob() {
  const img = createImage(80, 220, [0, 0, 0, 0]);
  for (let y = 16; y < 204; y += 1) {
    for (let x = 32; x < 48; x += 1) {
      img.rgba.set([218, 178, 74, 255], (y * 80 + x) * 4);
    }
  }
  return new Blob([encodeBrowserRgbaPng(img)], { type: 'image/png' });
}

await runTests({
  async stepByStepDiaochanOneToOneCompletePartsAndOptionBExport() {
    const tpl = catalogTemplates.find((t) => /6020|貂蝉/u.test(`${t.templateId}:${t.templateKey}`))
      ?? catalogTemplates.find((t) => /双刀/u.test(t.templateKey))
      ?? catalogTemplates[0];
    const expectedRedrawnParts = classifyParts(tpl).filter((p) => p.lane === 'character' || p.lane === 'weapon');
    const expectedCharParts = expectedRedrawnParts.filter((p) => p.lane === 'character');
    const refBlob = makeCharacterPngBlob([162, 114, 198]);
    const wpnBlob = makeWeaponPngBlob();

    // Step 1: Prepare & Generate Three-View Design Sheet (1:1 Original-Slot Free Mode, NOT Dual-Domain v2)
    let rec = await runner.prepareReskinRun({
      template: tpl,
      reference: refBlob,
      weaponReference: wpnBlob,
      userPrompt: '紫色古风少女，双丸子头长发，蝴蝶结腰封与广袖长裙',
      choice: null,
      fake: true,
      design: true,
      partMode: 'free',
      skinName: '紫蝶貂蝉',
    });
    assert.equal(rec.pipelineVersion, undefined, 'New free-mode runs must use 1:1 original-slot pipeline, not Dual-Domain v2');
    assert.equal(rec.checkpoint, 'design');

    rec = await runner.generateDesign(rec.runId, null, () => undefined);
    assert.equal(rec.requests[0].status, 'received');
    rec = await runner.acceptDesign(rec.runId);
    assert.equal(rec.checkpoint, 'pose');

    // Step 2: Generate Pose Image from weaponless Template Pose Image (guideNoWeaponOf)
    rec = await runner.drawPose(rec.runId, '', null, () => undefined);
    assert.equal(rec.checkpoint, 'pose');
    const poseReq = rec.requests.find((r) => r.kind === 'pose');
    assert.ok(poseReq);
    assert.equal(poseReq.status, 'received');
    assert.equal(poseReq.finalPrompt?.includes('anatomical mannequin'), false, 'Pose request must use template pose guide, not wooden mannequin');

    const poseStepView = await runner.loadReskinRunView(rec.runId);
    assert.ok(poseStepView.poseTemplate, 'Step 2 view must expose weaponless template pose guide as poseTemplate');

    // Step 2 -> Step 3: Accept Pose -> Plan 1:1 Original-Slot Free Sheets on Neutral Studio Gray
    // (zero invented ext_* parts; ONLY redundant head-subtree hair/veil slots absorbed into HEAD are auto-hidden!)
    rec = await runner.acceptPose(rec.runId);
    assert.equal(rec.checkpoint, 'sheets');
    assert.equal(rec.dualDomain, null, 'Dual-Domain must stay disabled on 1:1 free-mode runs');
    const sheetReqs = rec.requests.filter((r) => r.kind === 'sheet');
    const weaponReqs = rec.requests.filter((r) => r.kind === 'weapon');
    const isRigidWpn = Boolean(runner.reshapedWeaponOf ? runner.reshapedWeaponOf(tpl) : tpl.templateId !== '6020貂蝉');
    assert.ok(sheetReqs.length >= 1 && sheetReqs.length <= 4, `Expected 1..4 spacious free sheets, got ${sheetReqs.length}`);
    assert.equal(weaponReqs.length, isRigidWpn ? 1 : 0, isRigidWpn ? 'Expected 1 dedicated weapon request' : 'Deforming mesh weapon (6020貂蝉 sanbing) stays protected on-sheet via mesh_preserving_repaint');
    assert.equal(sheetReqs.every((r) => !r.dualDomainKind && r.partMode === 'free'), true);
    assert.equal(sheetReqs.every((r) => isNeutralStudioBackground(r.plan.backgroundColor) === false), true, 'Free sheets must use high-saturation palette-disjoint chroma background so gray/white faces, blindfolds & armor never suffer X-ray holes');

    // All hands open up with grip-centered symmetric padding (`freeParts`), using role-specific room (`dual_grip_front` tighter than palm/free hand).
    if (tpl.templateId === '6020貂蝉') {
      const mergedFree = Object.assign({}, ...sheetReqs.map((r) => r.freeParts ?? {}));
      const dcDoc = readSkel(getLoadedTemplate(tpl.templateId).readBytes(tpl.runtimeSets[0].skeletonPath));
      const dcTopo = analyzeHandTopology({ template: tpl, doc: dcDoc });
      assert.equal(dcTopo.get('zuoshou')?.role, 'dual_grip_back');
      assert.equal(dcTopo.get('zuozhi')?.role, 'dual_grip_front');
      assert.equal(dcTopo.get('youshou')?.role, 'free_hand');
      assert.equal('zuoshou' in mergedFree && 'zuozhi' in mergedFree && 'youshou' in mergedFree, true, 'All hands enter freeParts so morphology is unlocked around grip center');
      for (const hName of ['zuoshou', 'zuozhi', 'youshou']) {
        assert.ok(mergedFree[hName].offsetX < 0 && mergedFree[hName].offsetY < 0 && mergedFree[hName].offsetX === mergedFree[hName].offsetY, `${hName} uses symmetric grip-centered padding`);
      }
      const origOf = (rn) => expectedCharParts.find((c) => c.regionName === rn).region;
      assert.equal(-mergedFree.zuozhi.offsetX, Math.max(6, Math.ceil(0.12 * Math.max(origOf('zuozhi').originalWidth, origOf('zuozhi').originalHeight))));
      assert.equal(-mergedFree.zuoshou.offsetX, Math.max(8, Math.ceil(0.18 * Math.max(origOf('zuoshou').originalWidth, origOf('zuoshou').originalHeight))));
      assert.ok(-mergedFree.youshou.offsetX >= Math.max(10, Math.ceil(0.22 * Math.max(origOf('youshou').originalWidth, origOf('youshou').originalHeight))), 'free_hand keeps at least 0.22x symmetric room and may expand for pose silhouette');
    }

    const expectedAutoHidden = tpl.templateId === '6020貂蝉'
      ? ['houfa1_b', 'sansha1', 'sansha5', 'toufa1', 'toufa2', 'toufa4', 'tuofa']
      : (rec.autoHiddenRegions ?? []);
    if (tpl.templateId === '6020貂蝉') {
      assert.deepEqual(
        rec.autoHiddenRegions,
        expectedAutoHidden,
        '6020貂蝉 must auto-suppress ONLY the 7 redundant head-bone long-hair/veil slots already covered by HEAD, never body/skirt/turnaround parts',
      );
    }

    const dna = resolveTemplateDnaForPlan(tpl);
    const deadRegionSet = new Set([
      ...(dna?.visibility.staticUnmountedRegions ?? []),
      ...(dna?.visibility.staticUnreferencedRegions ?? []),
    ]);
    const activeLrSplitCount = (dna?.sharedLrPairs ?? []).filter(
      (p) => p.splitByDefault && !deadRegionSet.has(p.regionName),
    ).length;

    const plannedSlotNames = sheetReqs.flatMap((r) => r.plan.slots.map((s) => s.regionName));
    const baseOnSheetParts = (isRigidWpn ? expectedCharParts : expectedRedrawnParts).filter(
      (p) => !deadRegionSet.has(p.regionName),
    );
    const expectedOnSheetCount = baseOnSheetParts.length + activeLrSplitCount;
    assert.equal(
      plannedSlotNames.length + expectedAutoHidden.length,
      expectedOnSheetCount,
      `Every non-suppressed active on-sheet part (incl. LRshare splits, excl. dead parts) must be planned 1:1 (${plannedSlotNames.length} + ${expectedAutoHidden.length} vs ${expectedOnSheetCount})`,
    );
    assert.equal(new Set(plannedSlotNames).size, plannedSlotNames.length, 'Every planned on-sheet part appears strictly once');
    if (tpl.templateId === '6020貂蝉') {
      assert.equal(plannedSlotNames.includes('sanbing'), true, '6020貂蝉 sanbing stays on-sheet in 1:1 contour-locked mesh_preserving_repaint mode');
    }

    // Multi-bone sleeve/skirt/ribbon chains on 6020貂蝉 must receive generous >=0.40x anti-clipping padding.
    if (tpl.templateId === '6020貂蝉') {
      const mergedFreeParts = Object.assign({}, ...sheetReqs.map((r) => r.freeParts ?? {}));
      for (const chainRegion of ['youxiu3', 'xiabai_b', 'youqun1', 'zuopiaodai2']) {
        const partMeta = expectedCharParts.find((p) => p.regionName === chainRegion);
        const box = mergedFreeParts[chainRegion];
        assert.ok(partMeta && box, `Missing padded placement for ${chainRegion}`);
        assert.ok(
          box.width >= partMeta.region.originalWidth + 32 && box.height >= partMeta.region.originalHeight + 32,
          `Expected generous anti-clipping margin on ${chainRegion}, got ${box.width}x${box.height} vs ${partMeta.region.originalWidth}x${partMeta.region.originalHeight}`,
        );
      }
    }

    // Verify anti-burr edge polisher removes 1px contour pimples & 2px detached soft-alpha halo noise cleanly.
    const burred = createImage(32, 32);
    for (let y = 8; y < 24; y += 1) for (let x = 8; x < 24; x += 1) burred.rgba.set([160, 110, 195, 255], (y * 32 + x) * 4);
    burred.rgba.set([160, 110, 195, 255], (7 * 32 + 15) * 4); // 1px wall pimple sticking out of top edge
    burred.rgba.set([60, 50, 70, 90], (5 * 32 + 15) * 4); // detached 2px outer fuzzy halo pixel
    polishCutoutEdges(burred);
    assert.equal(burred.rgba[(7 * 32 + 15) * 4 + 3], 0, '1px contour burr/pimple shaved cleanly');
    assert.equal(burred.rgba[(5 * 32 + 15) * 4 + 3], 0, '2px detached outer fuzzy halo cleared completely');
    assert.equal(burred.rgba[(12 * 32 + 12) * 4 + 3], 255, 'solid interior stays 100% opaque');

    // Step 3 -> Step 4: Generate Complete Standalone 1:1 Parts & Remount onto Original Rig via widenInPlace
    rec = await runner.generateReskinRun(rec.runId, null, () => undefined);
    assert.equal(rec.checkpoint, 'generated');
    assert.equal(rec.errorCode, null);

    const view = await runner.loadReskinRunView(rec.runId);
    const expectedViewPartsCount = expectedRedrawnParts.length + activeLrSplitCount;
    assert.equal(view.parts.length, expectedViewPartsCount, `Parts count must match template + LRshare split views (${view.parts.length} vs ${expectedViewPartsCount})`);
    assert.equal(view.parts.some((p) => p.regionName.startsWith('ext_')), false, 'Zero newly invented ext_* parts allowed');
    if (tpl.templateId === '6020貂蝉') {
      const actualAutoHidden = view.parts.filter((p) => p.autoHidden).map((p) => p.regionName).sort();
      assert.deepEqual(actualAutoHidden, expectedAutoHidden, 'Only redundant head-bone hair/veil slots are marked autoHidden');
    }
    assert.equal(view.record.poseClamp ?? false, false, 'poseClamp must default to OFF so standalone parts stay 100% complete');
    assert.ok(view.qaReport, 'QA Gate report must be populated');
    assert.equal(view.qaReport.ok, true, `QA Gate must pass across all animations: ${JSON.stringify(view.qaReport.checks)}`);
    assert.ok(view.runtime?.skeleton, 'Shaped 1:1 skeleton override must be active');

    // Active idle main character parts must sort ahead of non-idle switch-frame character attachments in the parts panel.
    const charPartViews = view.parts.filter((p) => p.lane === 'character' && !p.autoHidden);
    const firstSwitchIdx = charPartViews.findIndex((p) => p.idleActive === false);
    const lastIdleIdx = charPartViews.map((p) => p.idleActive !== false).lastIndexOf(true);
    if (firstSwitchIdx >= 0 && lastIdleIdx >= 0) {
      assert.ok(lastIdleIdx < firstSwitchIdx, 'All idle main character parts must sort before animation switch-frame parts');
    }

    // Step 4 Local Edit: 1-click hide & 1-click undo on a real original template part (including hide -> undo -> re-hide via version chip or hide button)
    const targetHidePart = view.parts.find((p) => p.lane === 'character' && !p.regionName.includes('tou') && p.regionName !== 'daiji')?.regionName ?? view.parts[0].regionName;
    await runner.hideReskinPart(rec.runId, targetHidePart);
    const afterHide = await runner.loadReskinRunView(rec.runId);
    const hiddenEntry = afterHide.parts.find((p) => p.regionName === targetHidePart);
    assert.ok(hiddenEntry && hiddenEntry.hiddenVersions.includes(hiddenEntry.current) && hiddenEntry.isNew, 'First hide must mark part hidden and undoable (isNew)');
    const hiddenVersionIdx = hiddenEntry.current;

    await runner.undoReskinRepaint(rec.runId);

    // Re-hiding via existing '已隐藏' version chip must also restore undo tracking (isNew)
    await runner.chooseReskinPartVersion(rec.runId, targetHidePart, hiddenVersionIdx);
    const afterVersionRehide = await runner.loadReskinRunView(rec.runId);
    const rehiddenViaChip = afterVersionRehide.parts.find((p) => p.regionName === targetHidePart);
    assert.ok(rehiddenViaChip && rehiddenViaChip.current === hiddenVersionIdx && rehiddenViaChip.isNew, 'Re-hiding via 已隐藏 version chip must keep undo banner active');

    await runner.undoReskinRepaint(rec.runId);

    // Re-hiding via hideReskinPart must reuse the single hidden version without piling up duplicates
    await runner.hideReskinPart(rec.runId, targetHidePart);
    const afterSecondHide = await runner.loadReskinRunView(rec.runId);
    const rehiddenViaBtn = afterSecondHide.parts.find((p) => p.regionName === targetHidePart);
    assert.ok(rehiddenViaBtn && rehiddenViaBtn.hiddenVersions.length === 1 && rehiddenViaBtn.isNew, 'Re-hiding via hide button must reuse hidden version and stay undoable');

    await runner.undoReskinRepaint(rec.runId);
    await runner.setReskinCheckpoint(rec.runId, 'done');

    // Step 5: Export 2x Single-Skin `.spine` / `.skel` ZIP Bundle with 1:1 Original Part Images
    const zipBlob = await runner.exportReskinRunZip(rec.runId);
    const files = unzipSync(new Uint8Array(await zipBlob.arrayBuffer()));
    const paths = Object.keys(files);

    assert.ok(paths.includes('参考图/三视图设定图.png'), 'ZIP must contain 参考图/三视图设定图.png');
    assert.ok(paths.includes('参考图/同姿势母版.png'), 'ZIP must contain 参考图/同姿势母版.png');
    assert.equal(paths.some((p) => p.startsWith('images/ext_')), false, 'ZIP images/ must not contain invented ext_* parts');
    if (tpl.templateId === '6020貂蝉') {
      for (const expectedPng of ['images/shenti.png', 'images/youxiu3.png', 'images/yaodai.png', 'images/xiabai_b.png', 'images/sanbing.png']) {
        assert.ok(paths.includes(expectedPng), `ZIP must include 1:1 complete part ${expectedPng}`);
      }
      assert.equal(paths.includes('images/houfa1_b.png'), false, 'Auto-suppressed redundant long-hair slot houfa1_b is cleanly omitted from exported editor skin');
    }

    const editorSkelEntry = paths.find((p) => p.includes('/') && p.endsWith('.skel'))
      ?? paths.find((p) => p.endsWith('.skel') && !p.endsWith('.skel.bytes'));
    assert.ok(editorSkelEntry, 'ZIP must contain editor .skel');
    const editorDoc = readSkel(files[editorSkelEntry]);
    assert.equal(editorDoc.skins.length, 1, 'Editor .skel must have strictly 1 clean skin');
    assert.equal(editorDoc.slots[0].name, '[REF_同姿势母版]', 'Slot 0 must be [REF_同姿势母版]');
    assert.ok(editorDoc.nonessential !== null, 'Editor .skel must synthesize nonessential mesh edges & metadata');
  },

  async liveHostProviderAutoAdvanceValidatesFreeOneToOneOutputKindsAndSchemas() {
    const tpl = catalogTemplates.find((t) => /双刀/u.test(t.templateKey)) ?? catalogTemplates[0];
    const loadedTpl = getLoadedTemplate(tpl.templateId);
    const skelBytes = loadedTpl.readBytes(tpl.runtimeSets[0].skeletonPath);
    const pagePma = loadedTpl.decode(tpl.runtimeSets[0].pages[0].relativePath, 'associated');
    const templateOriginals = new Map();
    for (const part of classifyParts(tpl)) {
      if (part.lane !== 'character' && part.lane !== 'weapon') continue;
      const origImg = part.originalRelativePath ? loadedTpl.decode(part.originalRelativePath, 'straight') : null;
      templateOriginals.set(
        part.regionName,
        origImg && origImg.width === part.region.originalWidth && origImg.height === part.region.originalHeight
          ? origImg
          : extractOriginalPart(pagePma, part.region),
      );
    }
    const refBlob = makeCharacterPngBlob([64, 118, 206]);
    const wpnBlob = makeWeaponPngBlob();

    const capabilities = {
      maxReferenceCount: 4,
      supportedSizes: ['1024x1024', '1536x1024', '1024x1536'],
      supportsAlpha: true,
      maxBatchCount: 1,
    };
    const modelChoice = {
      id: 'dmx/gpt-image-2',
      modelName: 'GPT Image 2',
      providerId: 'p',
      providerProfileId: 'pp',
      localModelId: 'm',
      remoteModelId: 'gpt-image-2',
      providerConfigRevision: 'r',
      manifestRevision: 'mr',
      operationProfileId: 'op',
      bindingId: 'b',
      requestCodecId: 'rc',
      resultCodecId: 'rr',
      credentialConfigured: true,
      capabilities,
    };

    const issuedKinds = [];
    const hostRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsk-closed-loop-host-'));
    const sha = (bytes) => `sha256-${crypto.createHash('sha256').update(bytes).digest('hex')}`;

    const host = createLocalWorkflowGenerationHost({
      root: hostRoot,
      templateRoot: hostRoot,
      validateSelection: async () => capabilities,
      executeProvider: async (_session, input) => {
        input.markProviderIssued();
        const req = input.request;
        issuedKinds.push({ outputKind: req.outputKind, bg: req.parameters.backgroundColor, roles: req.references.map((r) => r.roles[0]) });

        const refDecoded = decodeBrowserRgbaPng(new Uint8Array(await refBlob.arrayBuffer()));
        const charImg = { width: refDecoded.width, height: refDecoded.height, rgba: new Uint8Array(refDecoded.rgba) };
        const wpnDecoded = decodeBrowserRgbaPng(new Uint8Array(await wpnBlob.arrayBuffer()));
        const wpnImg = { width: wpnDecoded.width, height: wpnDecoded.height, rgba: new Uint8Array(wpnDecoded.rgba) };
        const bgHex = req.parameters.backgroundColor || '#22cc44';

        let outImg;
        if (req.outputKind === 'reskin-design') {
          outImg = fakeDesignSheet(charImg, wpnImg, bgHex);
        } else if (req.outputKind === 'reskin-pose' || req.outputKind === 'reskin-pose-master') {
          const guideBytes = input.resolveArtifact(req.references[0].artifactRef).bytes;
          const guideDecoded = decodeBrowserRgbaPng(new Uint8Array(guideBytes));
          const isOpaquePaperOrGray = guideDecoded.rgba[3] === 255 && (
            (guideDecoded.rgba[0] === 238 && guideDecoded.rgba[1] === 240 && guideDecoded.rgba[2] === 243)
            || (guideDecoded.rgba[0] === 128 && guideDecoded.rgba[1] === 128 && guideDecoded.rgba[2] === 128)
          );
          assert.ok(
            isOpaquePaperOrGray || guideDecoded.rgba[3] === 0,
            'Free-mode pose guide must use neutral studio-paper (#eef0f3), studio-gray (#808080), or transparent 1:1 pose guide',
          );
          outImg = fakePoseImage(
            { width: guideDecoded.width, height: guideDecoded.height, rgba: new Uint8Array(guideDecoded.rgba) },
            charImg,
            bgHex,
          );
        } else if (req.outputKind === 'reskin-sheet-free') {
          const currentRec = [...memRuns.values()].find((r) => `reskin-${r.runId}` === req.projectId);
          const matchIdx = currentRec.requests.findIndex((r) => r.operationId === req.operationId);
          const matchReq = currentRec.requests[matchIdx];
          const sheetBlob = memBlobs.get(`${currentRec.runId}:sheet:${matchIdx}`);
          const sheetDecoded = decodeBrowserRgbaPng(new Uint8Array(await sheetBlob.arrayBuffer()));
          const sheetImg = { width: sheetDecoded.width, height: sheetDecoded.height, rgba: new Uint8Array(sheetDecoded.rgba) };
          const placeholders = new Set([
            ...Object.keys(matchReq.freeParts ?? {}),
            ...matchReq.plan.slots.map((s) => s.regionName).filter((name) => isHead(tpl, name)),
          ]);
          outImg = fakeRepaintFreeSheet(sheetImg, bgHex, placeholders, matchReq.plan);
        } else if (req.outputKind === 'reskin-weapon') {
          const currentRec = [...memRuns.values()].find((r) => `reskin-${r.runId}` === req.projectId);
          const matchReq = currentRec.requests.find((r) => r.operationId === req.operationId);
          const wpnRegion = matchReq.plan.slots[0].regionName;
          outImg = fakeRepaintWeapon(matchReq.plan, templateOriginals.get(wpnRegion));
        } else {
          throw new Error(`Unexpected outputKind in 1:1 free-mode closed-loop pipeline: ${req.outputKind}`);
        }
        return { bytes: encodeBrowserRgbaPng(outImg) };
      },
    });

    const dispatch = (method, pathname, body, searchParams = new URLSearchParams()) => (
      host.dispatch({ method, pathname: `/api/local-workflow-generation${pathname}`, body, searchParams, sessionHash: 'closed-loop-session' })
    );

    // Wire `ReskinServiceDeps` directly into `localWorkflowGenerationHost.mjs` so EVERY Host reference-role shape & prompt rule is verified!
    const hostDeps = {
      pollMs: 5,
      async prepare(input) {
        const uploadedRefs = [];
        for (const ref of input.references) {
          const bytes = new Uint8Array(await ref.blob.arrayBuffer());
          const meta = { imageId: ref.imageId, version: ref.version, sha256: ref.sha256, sourceKind: ref.sourceKind, roles: ref.roles };
          const up = await dispatch('POST', '/references', {
            projectId: input.projectId,
            reference: meta,
            base64: Buffer.from(bytes).toString('base64'),
          });
          assert.equal(up.status, 200, `Host rejected reference upload for ${input.outputKind}: ${JSON.stringify(up.body)}`);
          uploadedRefs.push(up.body);
        }
        const operationId = `op-${crypto.randomUUID()}`;
        const base = {
          outputKind: input.outputKind,
          references: uploadedRefs,
          userPrompt: input.userPrompt,
          correctionPrompt: '',
          richness: 'standard',
          handheldScope: 'include',
          parameters: input.parameters,
          ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
        };
        return {
          schemaVersion: 'workflow-generation-1',
          operationId,
          projectId: input.projectId,
          outputKind: input.outputKind,
          intent: 'new',
          userPrompt: input.userPrompt,
          correctionPrompt: '',
          finalPrompt: compileWorkflowPrompt(base),
          styleLockPrompt: STYLE_LOCK_PROMPT,
          styleLockVersion: 'short-style-4.8.1',
          styleLockHash: sha(Buffer.from(STYLE_LOCK_PROMPT)),
          styleLockSent: false,
          splitRuleId: null,
          richness: 'standard',
          handheldScope: 'include',
          ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
          ruleHash: sha(Buffer.from('reskin')),
          promptLanguage: 'en',
          model: modelChoice,
          capabilities,
          parameters: input.parameters,
          references: uploadedRefs,
          parentImageId: null,
        };
      },
      async start(frozen) {
        const res = await dispatch('POST', '/requests', frozen);
        assert.equal(res.status, 200, `Host rejected ${frozen.outputKind} request: ${JSON.stringify(res.body)}`);
        await host.settle();
      },
      async get(operationId, projectId) {
        await host.settle();
        const res = await dispatch('GET', `/requests/${operationId}`, undefined, new URLSearchParams({ projectId }));
        assert.equal(res.status, 200);
        return res.body;
      },
      async receive(receipt, onOutput) {
        for (const out of receipt.outputs ?? []) {
          const dl = await dispatch(
            'GET',
            `/requests/${receipt.generationId}/outputs/${out.outputIndex}`,
            undefined,
            new URLSearchParams({ projectId: receipt.projectId }),
          );
          assert.equal(dl.status, 200);
          const pngBytes = dl.binary?.bytes ?? dl.rawBytes ?? dl.body;
          await onOutput({ outputIndex: out.outputIndex, blob: new Blob([pngBytes], { type: 'image/png' }) });
          await dispatch('POST', `/requests/${receipt.generationId}/ack`, {
            projectId: receipt.projectId,
            outputIndex: out.outputIndex,
            sha256: out.sha256,
          });
        }
      },
      async cancel() { return false; },
    };

    const startRec = await runner.prepareReskinRun({
      template: tpl,
      reference: refBlob,
      weaponReference: wpnBlob,
      userPrompt: '冰蓝仙子，及腰长发，一体长裙，广袖与腰飘带',
      choice: modelChoice,
      fake: false,
      design: true,
      partMode: 'free',
      autoAdvance: true,
    });

    const autoResult = await executeAutoAdvancePipeline({
      runId: startRec.runId,
      choice: modelChoice,
      isStopped: () => false,
      isDeleted: () => false,
      onStepUpdate: () => undefined,
      onRecordChanged: () => undefined,
      deps: {
        getRun: (id) => memRuns.has(id) ? Promise.resolve(structuredClone(memRuns.get(id))) : Promise.resolve(undefined),
        generateDesign: (id, ch, prog) => runner.generateDesign(id, ch, prog, hostDeps),
        acceptDesign: (id) => runner.acceptDesign(id),
        drawPose: (id, note, ch, prog) => runner.drawPose(id, note, ch, prog, hostDeps),
        acceptPose: (id) => runner.acceptPose(id),
        generateReskinRun: (id, ch, prog) => runner.generateReskinRun(id, ch, prog, hostDeps),
        setReskinCheckpoint: (id, to) => runner.setReskinCheckpoint(id, to),
        setReskinMeta: (id, patch) => runner.setReskinMeta(id, patch),
      },
    });

    assert.equal(autoResult.status, 'reached-preview', `Auto-advance failed: ${JSON.stringify(autoResult)}`);
    assert.ok(issuedKinds.length >= 4 && issuedKinds.length <= 5, `Expected 4..5 Host requests, got ${issuedKinds.length}`);
    assert.equal(issuedKinds[0].outputKind, 'reskin-design');
    assert.equal(issuedKinds[1].outputKind, 'reskin-pose');
    assert.deepEqual(issuedKinds[1].roles, ['reskin-assembly-guide', 'reskin-design-sheet']);
    assert.equal(issuedKinds[2].outputKind, 'reskin-sheet-free');
    assert.deepEqual(issuedKinds[2].roles, ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-design-sheet']);
    assert.equal(issuedKinds.at(-1).outputKind, 'reskin-weapon');

    const liveView = await runner.loadReskinRunView(startRec.runId);
    const liveDna = resolveTemplateDnaForPlan(tpl);
    const liveDeadSet = new Set([
      ...(liveDna?.visibility.staticUnmountedRegions ?? []),
      ...(liveDna?.visibility.staticUnreferencedRegions ?? []),
    ]);
    const liveLrSplitCount = (liveDna?.sharedLrPairs ?? []).filter(
      (p) => p.splitByDefault && !liveDeadSet.has(p.regionName),
    ).length;
    const expectedPartsCount = classifyParts(tpl).filter((p) => p.lane === 'character' || p.lane === 'weapon').length + liveLrSplitCount;
    assert.equal(liveView.parts.length, expectedPartsCount, 'Template + LRshare split parts count preserved');
    assert.equal(liveView.parts.some((p) => p.regionName.startsWith('ext_')), false);
    if (tpl.templateId === '217双刀兵') {
      const freeSheets = liveView.record.requests.filter((r) => r.kind === 'sheet');
      const mergedFree = Object.assign({}, ...freeSheets.map((r) => r.freeParts ?? {}));
      const hasYoushouFree = 'youshou' in mergedFree || ('youshou__LR_L' in mergedFree && 'youshou__LR_R' in mergedFree);
      const youshouBox = mergedFree.youshou ?? mergedFree.youshou__LR_L;
      assert.equal(hasYoushouFree && 'zuoshou' in mergedFree, true, '217双刀兵 sword-gripping hands enter freeParts with grip-centered padding');
      assert.ok(youshouBox.offsetX < 0 && youshouBox.offsetX === youshouBox.offsetY);
      assert.ok(mergedFree.zuoshou.offsetX < 0 && mergedFree.zuoshou.offsetX === mergedFree.zuoshou.offsetY);
      const hasJiao2Free = 'jiao2' in mergedFree || ('jiao2__LR_L' in mergedFree && 'jiao2__LR_R' in mergedFree);
      assert.equal('jiao1' in mergedFree && hasJiao2Free, true, '217双刀兵 footwear opens up freely');
    }
    assert.equal(liveView.qaReport?.ok, true);

    // Regression: real (`fake: false`) local repaint of a non-LR part sharing a sheet with `__LR_L`/`__LR_R` virtual slots
    // must render the style-anchor sheet (`anchorBlob`) without throwing `RESKIN_SHEET_ORIGINAL_MISSING:*__LR_L`,
    // and in-place repainting a virtual `__LR_L` slot directly with a note must also succeed without polluting `preparedCache`.
    const sheetWithLr = liveView.record.requests.find(
      (r) => r.kind === 'sheet' && !r.trackRole && r.plan.slots.some((s) => /__LR_(?:L|R)$/u.test(s.regionName)),
    );
    assert.ok(sheetWithLr, 'Expected live protagonist sheet with virtual __LR_L/__LR_R slots');
    const lrSlotOnSheet = sheetWithLr.plan.slots.find((s) => /__LR_(?:L|R)$/u.test(s.regionName))?.regionName;
    const nonLrSlotOnSameSheet = sheetWithLr.plan.slots.find((s) => !/__LR_(?:L|R)$/u.test(s.regionName))?.regionName;
    assert.ok(lrSlotOnSheet && nonLrSlotOnSameSheet, 'Sheet with LR slots must also carry a non-LR sibling slot');

    const nonLrRepaint = await runner.repaintReskinParts(
      startRec.runId,
      { regions: [nonLrSlotOnSameSheet], note: '', choice: modelChoice, partMode: 'free' },
      () => undefined,
      hostDeps,
    );
    assert.equal(nonLrRepaint.errorCode, null, `Live repaint next to ${lrSlotOnSheet} failed: ${nonLrRepaint.errorCode}`);
    assert.deepEqual(nonLrRepaint.failedRegions, []);

    const lrInPlaceRepaint = await runner.repaintReskinParts(
      startRec.runId,
      { regions: [lrSlotOnSheet], note: '加强细节纹理', choice: modelChoice, partMode: 'free' },
      () => undefined,
      hostDeps,
    );
    assert.equal(lrInPlaceRepaint.errorCode, null, `Live in-place repaint of ${lrSlotOnSheet} failed: ${lrInPlaceRepaint.errorCode}`);
    assert.deepEqual(lrInPlaceRepaint.failedRegions, []);

    const afterRepaintView = await runner.loadReskinRunView(startRec.runId);
    assert.equal(afterRepaintView.qaReport?.ok, true, 'QA Gate remains green after live repaint beside and on virtual LR slots');
  },

  async freeModePreAnchorsPoseHeadAndAutoCorrectsMirroredHeadFacing() {
    // 1. Verify all 17 templates have properly framed RigViewports (including 6028吕布 / 主角1 / 主角2 with inactive full-screen slash attachments).
    for (const tpl of catalogTemplates) {
      const loaded = getLoadedTemplate(tpl.templateId);
      const doc = readSkel(loaded.readBytes(loaded.runtime.skeletonPath));
      const vp = computeRigViewport(tpl, doc, undefined, 1024);
      assert.ok(vp.joints.headRadiusPx >= 35, `${tpl.templateId} headRadiusPx too small: ${vp.joints.headRadiusPx}`);
      assert.ok(vp.joints.head[0] >= 340 && vp.joints.head[0] <= 700, `${tpl.templateId} head X off-center: ${vp.joints.head[0]}`);
    }

    // 2. Unit-test alignHeadFacingToPose on an asymmetric 3/4 right-facing head (dark ponytail left, pale face + red scar right).
    const makeRightFacingSwordsmanHead = (w, h) => {
      const img = createImage(w, h);
      for (let y = Math.round(h * 0.10); y < Math.round(h * 0.86); y += 1) {
        for (let x = Math.round(w * 0.14); x < Math.round(w * 0.86); x += 1) {
          const nx = (x - w * 0.50) / (w * 0.36);
          const ny = (y - h * 0.48) / (h * 0.38);
          // High topknot on upper-left + main cranium
          const inTopknot = x >= w * 0.14 && x <= w * 0.44 && y >= h * 0.10 && y <= h * 0.38;
          if (!inTopknot && nx * nx + ny * ny > 1) continue;
          const isFaceRight = x >= w * 0.44 && y >= h * 0.38 && y <= h * 0.80 && nx * nx + ny * ny <= 0.86;
          const isRedScar = isFaceRight && y >= Math.round(h * 0.58) && y <= Math.round(h * 0.62);
          const rgb = isRedScar ? [196, 44, 52] : isFaceRight ? [232, 198, 178] : [34, 32, 46];
          img.rgba.set([...rgb, 255], (y * w + x) * 4);
        }
      }
      return img;
    };
    const flipX = (src) => {
      const out = createImage(src.width, src.height);
      for (let y = 0; y < src.height; y += 1) {
        for (let x = 0; x < src.width; x += 1) {
          const f = (y * src.width + x) * 4;
          const t = (y * src.width + (src.width - 1 - x)) * 4;
          out.rgba.set(src.rgba.subarray(f, f + 4), t);
        }
      }
      return out;
    };
    const poseHead = makeRightFacingSwordsmanHead(240, 240);
    const sameHead = makeRightFacingSwordsmanHead(180, 180);
    const wrongLeftHead = flipX(sameHead);
    assert.equal(alignHeadFacingToPose(sameHead, poseHead).flipped, false, 'Already right-facing head stays untouched');
    const fixed = alignHeadFacingToPose(wrongLeftHead, poseHead);
    assert.equal(fixed.flipped, true, 'Wrongly left-facing head is detected and flipped to match right-facing pose');

    // Verify face brightness centroid on fixed.image is now on the RIGHT (+X) of total head opaque centroid!
    const faceSideBias = (img) => {
      let allX = 0, allN = 0, brightX = 0, brightN = 0;
      for (let y = 0; y < img.height; y += 1) {
        for (let x = 0; x < img.width; x += 1) {
          const idx = (y * img.width + x) * 4;
          if (img.rgba[idx + 3] < 128) continue;
          allX += x; allN += 1;
          const luma = 0.299 * img.rgba[idx] + 0.587 * img.rgba[idx + 1] + 0.114 * img.rgba[idx + 2];
          if (luma > 135) { brightX += x; brightN += 1; }
        }
      }
      return (brightX / Math.max(1, brightN)) - (allX / Math.max(1, allN));
    };
    assert.ok(faceSideBias(wrongLeftHead) < -4, 'Mirrored input head faces left');
    assert.ok(faceSideBias(fixed.image) > 4, 'Auto-aligned head faces right matching Pose Image');

    // 3. End-to-end closed-loop runner test on 217双刀兵:
    //    (a) Step 3 parts sheet builds all 3 comparison sheets:
    //        1. templateOriginal (模板的原始部件图)
    //        2. poseDecomposed   (皮肤姿势图按模板部件拆解后的部件图)
    //        3. original         (即将发送给AI生图的纯轮廓部件图，所有部位含头部与握持手均为纯色轮廓并带上方部位标注);
    //    (b) Legacy waiting runs auto-upgrade to all 3 sheets on loadReskinRunView;
    //    (c) Even if the model returns a mirrored left-facing head in the `head` slot, runner flips it to face right!
    const dualBladeTpl = catalogTemplates.find((t) => t.templateId === '217双刀兵') ?? catalogTemplates[0];
    const rec0 = await runner.prepareReskinRun({
      template: dualBladeTpl,
      reference: makeCharacterPngBlob([86, 72, 112]),
      userPrompt: '双刀剑客，左颊刀疤，高马尾黑发',
      choice: null,
      fake: true,
      design: true,
      partMode: 'free',
    });
    await runner.generateDesign(rec0.runId, null, () => undefined);
    await runner.acceptDesign(rec0.runId);
    await runner.drawPose(rec0.runId, '', null, () => undefined);
    const atSheets = await runner.acceptPose(rec0.runId);
    const headSheetIdx = atSheets.requests.findIndex((r) => r.kind === 'sheet' && r.plan.slots.some((s) => isHead(dualBladeTpl, s.regionName)));
    assert.ok(headSheetIdx >= 0, 'Found sheet containing HEAD slot');
    const headSheetReq = atSheets.requests[headSheetIdx];
    const headSlot = headSheetReq.plan.slots.find((s) => isHead(dualBladeTpl, s.regionName));

    // Verify all 3 comparison sheets are returned by loadReskinRunView at the sheets checkpoint.
    const sheetViewIdx = atSheets.requests.slice(0, headSheetIdx).filter((r) => r.kind === 'sheet').length;
    const atSheetsView = await runner.loadReskinRunView(rec0.runId);
    const trioSheet = atSheetsView.sheets[sheetViewIdx];
    assert.ok(trioSheet, 'Found matching sheet in loadReskinRunView.sheets');
    assert.ok(trioSheet.templateOriginal, 'Comparison image 1 (templateOriginal) exists');
    assert.ok(trioSheet.poseDecomposed, 'Comparison image 2 (poseDecomposed) exists');
    assert.ok(trioSheet.original, 'Comparison image 3 (AI pure-silhouette input) exists');
    assert.ok(trioSheet.plan && trioSheet.plan.slots.length > 0, 'Sheet plan is attached for synchronized UI slot overlay');

    const tplDecoded = decodeBrowserRgbaPng(new Uint8Array(await trioSheet.templateOriginal.arrayBuffer()));
    const poseDecDecoded = decodeBrowserRgbaPng(new Uint8Array(await trioSheet.poseDecomposed.arrayBuffer()));
    const headSheetDecoded = decodeBrowserRgbaPng(new Uint8Array(await trioSheet.original.arrayBuffer()));
    assert.equal(tplDecoded.rgba[3], 0, 'Comparison image 1 has transparent background');
    assert.equal(poseDecDecoded.rgba[3], 0, 'Comparison image 2 has transparent background');

    const sheetBg = parseHexColor(headSheetReq.plan.backgroundColor);
    const dbDoc = readSkel(getLoadedTemplate(dualBladeTpl.templateId).readBytes(dualBladeTpl.runtimeSets[0].skeletonPath));
    const dbGripHands = gripHandRegionsFromTopology(analyzeHandTopology({ template: dualBladeTpl, doc: dbDoc }));
    for (const slot of headSheetReq.plan.slots) {
      let tplOpaque = 0;
      let poseOpaque = 0;
      let silhouettePixels = 0;
      let leakedFullColorPixels = 0;
      const seenSilhouetteRgb = new Set();
      for (let y = slot.y; y < slot.y + slot.height; y += 1) {
        for (let x = slot.x; x < slot.x + slot.width; x += 1) {
          const idx = (y * headSheetDecoded.width + x) * 4;
          if (tplDecoded.rgba[idx + 3] > 16) tplOpaque += 1;
          if (poseDecDecoded.rgba[idx + 3] > 16) poseOpaque += 1;
          const dist = channelDistance(headSheetDecoded.rgba, idx, sheetBg);
          if (dist > 0) {
            if (dist <= FREE_GUIDE_DISTANCE) {
              silhouettePixels += 1;
              seenSilhouetteRgb.add(`${headSheetDecoded.rgba[idx]},${headSheetDecoded.rgba[idx + 1]},${headSheetDecoded.rgba[idx + 2]}`);
            } else {
              leakedFullColorPixels += 1;
            }
          }
        }
      }
      assert.ok(tplOpaque > 10, `Slot ${slot.regionName} has template part pixels on Sheet 1`);
      assert.ok(poseOpaque > 10, `Slot ${slot.regionName} has pose-decomposed pixels on Sheet 2`);
      assert.ok(silhouettePixels > 10, `Slot ${slot.regionName} has pure silhouette pixels on Sheet 3`);
      assert.equal(leakedFullColorPixels, 0, `Slot ${slot.regionName} has zero leaked full-color pixels on Sheet 3`);
      if (dbGripHands.has(slot.regionName)) {
        assert.ok(seenSilhouetteRgb.size >= 2, `Grip hand slot ${slot.regionName} renders multi-tone finger-pose guide on Sheet 3 (colors=${seenSilhouetteRgb.size})`);
      } else {
        assert.equal(seenSilhouetteRgb.size, 1, `Slot ${slot.regionName} silhouette on Sheet 3 uses 100% uniform pure solid color`);
      }

      // Verify part label pill is drawn strictly above the slot silhouette on Sheet 3.
      let labelInkPixels = 0;
      const bandTop = Math.max(0, slot.y - 22);
      for (let y = bandTop; y < slot.y; y += 1) {
        for (let x = slot.x; x < slot.x + slot.width; x += 1) {
          const idx = (y * headSheetDecoded.width + x) * 4;
          if (channelDistance(headSheetDecoded.rgba, idx, sheetBg) > FREE_GUIDE_DISTANCE) {
            labelInkPixels += 1;
          }
        }
      }
      assert.ok(labelInkPixels >= 12, `Slot ${slot.regionName} has anatomical label above silhouette on Sheet 3 (got ${labelInkPixels} ink px)`);
    }

    // Verify legacy waiting runs (missing sheetLayoutRules & missing comparison blobs) auto-upgrade on loadReskinRunView.
    const savedRec = memRuns.get(rec0.runId);
    for (const req of savedRec.requests) {
      if (req.kind === 'sheet') delete req.sheetLayoutRules;
    }
    memBlobs.delete(`${rec0.runId}:sheet-template:${headSheetIdx}`);
    memBlobs.delete(`${rec0.runId}:sheet-pose:${headSheetIdx}`);
    const upgradedView = await runner.loadReskinRunView(rec0.runId);
    assert.ok(upgradedView.sheets[sheetViewIdx].templateOriginal, 'Legacy waiting run auto-synthesized Sheet 1');
    assert.ok(upgradedView.sheets[sheetViewIdx].poseDecomposed, 'Legacy waiting run auto-synthesized Sheet 2');
    assert.equal(
      upgradedView.record.requests[headSheetIdx].sheetLayoutRules,
      3,
      'Legacy waiting run stamped sheetLayoutRules = 3 after auto-upgrade',
    );

    // Inject a synthetic sheet result where `head` was drawn mirrored (facing LEFT) while body parts were painted normally,
    // then run generateReskinRun (which reuses pre-stored result blobs or cuts them) -> verify output head faces RIGHT!
    const fakeNormalResult = fakeRepaintFreeSheet(
      { width: headSheetDecoded.width, height: headSheetDecoded.height, rgba: new Uint8Array(headSheetDecoded.rgba) },
      headSheetReq.plan.backgroundColor,
      new Set(headSheetReq.plan.slots.filter((s) => !isHead(dualBladeTpl, s.regionName)).map((s) => s.regionName)),
      headSheetReq.plan,
    );
    const wrongSlotHead = flipX(makeRightFacingSwordsmanHead(headSlot.width, headSlot.height));
    for (let sy = 0; sy < headSlot.height; sy += 1) {
      for (let sx = 0; sx < headSlot.width; sx += 1) {
        const dst = ((headSlot.y + sy) * fakeNormalResult.width + (headSlot.x + sx)) * 4;
        const src = (sy * headSlot.width + sx) * 4;
        if (wrongSlotHead.rgba[src + 3] >= 128) {
          fakeNormalResult.rgba.set(wrongSlotHead.rgba.subarray(src, src + 4), dst);
        } else {
          fakeNormalResult.rgba.set([...sheetBg, 255], dst);
        }
      }
    }
    memBlobs.set(`${rec0.runId}:result:${headSheetIdx}`, new Blob([encodeBrowserRgbaPng(fakeNormalResult)], { type: 'image/png' }));
    await runner.generateReskinRun(rec0.runId, null, () => undefined);
    const viewAfter = await runner.loadReskinRunView(rec0.runId);
    const headPartView = viewAfter.parts.find((p) => p.regionName === headSlot.regionName);
    assert.ok(headPartView, 'Head part view exists');
    const finalHeadDecoded = decodeBrowserRgbaPng(new Uint8Array(await headPartView.thumb.arrayBuffer()));
    assert.ok(
      faceSideBias(finalHeadDecoded) > 2,
      `Expected runner to auto-align mirrored HEAD to Pose Image's RIGHT facing, got bias=${faceSideBias(finalHeadDecoded).toFixed(2)}`,
    );
  },

  async runnerPoseLocalEditRedrawPreservesSelectedBasePoseAndRerollOption() {
    const { collectPriorPoseNotes } = await import('../src/modules/reskin/promptPreview.ts');
    const tpl = catalogTemplates.find((t) => t.templateId === '6019甄姬') ?? catalogTemplates[0];
    const refImg = createImage(128, 128, [88, 122, 198, 255]);
    const refBlob = new Blob([encodeBrowserRgbaPng(refImg)], { type: 'image/png' });

    let rec = await runner.prepareReskinRun({
      template: tpl,
      reference: refBlob,
      userPrompt: '蓝白仙裙高马尾少女',
      choice: null,
      fake: true,
      design: true,
      partMode: 'free',
    });
    rec = await runner.generateDesign(rec.runId, null, () => undefined);
    rec = await runner.acceptDesign(rec.runId);

    // 1. Initial Pose (index 1) -> from scratch (`basePose` undefined, `mannequinPose` omitted in 1:1 free mode)
    rec = await runner.drawPose(rec.runId, '', null, () => undefined);
    assert.equal(rec.requests[1].kind, 'pose');
    assert.equal(rec.requests[1].mannequinPose, undefined);
    assert.equal(rec.requests[1].basePose, undefined);
    assert.equal(rec.requests[1].finalPrompt?.includes('待局部修改的当前同姿势基线图'), false);

    // 2. Local edit on Pose 1 (`basePoseIndex: 1`) -> attaches Pose 1 as `图2` (`reskin-pose-image`)
    rec = await runner.drawPose(rec.runId, '头发和头都分离了，需要接一下', null, () => undefined, undefined, null, null, 1);
    assert.equal(rec.requests[2].basePose, 1);
    assert.equal(rec.requests[2].mannequinPose, undefined);
    assert.ok(rec.requests[2].finalPrompt?.includes('图2：待局部修改的当前同姿势基线图'));
    assert.ok(rec.requests[2].finalPrompt?.includes('修改要求：头发和头都分离了，需要接一下'));

    // 3. Switch back to Pose 1 (`basePoseIndex: 1`) after Pose 2 -> still locks onto Pose 1 (`basePose === 1`), and accumulates prior notes
    rec = await runner.drawPose(rec.runId, '右手改成纤细手指', null, () => undefined, undefined, null, null, 1);
    assert.equal(rec.requests[3].basePose, 1);
    assert.deepEqual(collectPriorPoseNotes(rec), ['头发和头都分离了，需要接一下', '右手改成纤细手指']);

    // 4. Full reroll (`basePoseIndex: null`) -> omits `reskin-pose-image` and draws cleanly from mannequin + design
    rec = await runner.drawPose(rec.runId, '头发和头都分离了，需要接一下；右手改成纤细手指', null, () => undefined, undefined, null, null, null);
    assert.equal(rec.requests[4].basePose, undefined);
    assert.equal(rec.requests[4].finalPrompt?.includes('待局部修改的当前同姿势基线图'), false);
  },
});

process.exit(process.exitCode ?? 0);


