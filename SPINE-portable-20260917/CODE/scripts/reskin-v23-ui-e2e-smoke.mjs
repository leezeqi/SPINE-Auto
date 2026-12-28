#!/usr/bin/env node
// Strict Zero-Backdoor End-to-End UI-Default Acceptance Suite (Spine Universal Reskin Engine v2.3)
// Exercises the REAL `requestPlan.ts`, `promptPreview.ts`, and `runner.ts` state machine with browser UI defaults
// across all 60 templates (17 shipped dist + 43 custom-* on disk) — NEVER calling low-level unified compiler helpers directly:
//   1. Synchronous `resolveTemplateDnaForPlan(template)` (0 extra args) across all 60 templates + pre-submission
//      `estimateReskinRequestBudget` & `buildComposerPromptPreviews` multi-track parity on `502 魔神司马懿`.
//   2. Full step-by-step UI-default journey on `502 魔神司马懿` (`custom-c512e00e16e6`, zero extra config flags) +
//      `502 魔神司马懿-tx` (`custom-a915980432d6` `eff/*` OKLab harmonization) + live Host (`fake: false`) SHA-256
//      track-isolation proof: dual pose requests (`protagonist` + `companion-pose`), isolated `view.poseTracks`,
//      per-track pose reroll without clobbering `record.pose`, UV + `phantom-completion` (`kl_fa6`) redraw,
//      `LRshare` `_L/_R` foot split in Pixi Spine 3.8, `wuqibing` 0-drift `skill1` deform preservation, and
//      Step 4 `view.parts` `kl_*` local repaint via `repaintReskinParts`.
//   3. Full end-to-end runner journeys on `211 祝融` (`custom-06c8ea9a4e97` dual falcon instances `67:niao2zx` &
//      `142:niao2zx2`), `主角召唤（白色）` (`custom-434e68bab274` `skill_charge2` warhorse isolation), and
//      `228 庞德` (`custom-689d765a84a1` `weaponPolicy: 'auto_theme'` dual rigid `multi-weapon` reshape).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unzipSync } from '../.toolchain/npm-workspace/node_modules/fflate/esm/index.mjs';
import { createLocalWorkflowGenerationHost } from './host-modules/localWorkflowGenerationHost.mjs';
import { createNodeOnnxProbabilityPredictor } from './host-modules/nodeOnnxMatting.mjs';
import { codeRoot, readDistCatalog, runTests, templateAssetRoot } from './reskin-test-lib.mjs';

const selfFilePath = fileURLToPath(import.meta.url);
const fflateUrl = pathToFileURL(
  path.resolve(codeRoot, '.toolchain/npm-workspace/node_modules/fflate/esm/index.mjs'),
).href;

// ---- Self-audit: guarantee zero direct backdoor calls to the low-level unified compiler ----
{
  const ownSrc = fs.readFileSync(selfFilePath, 'utf8');
  const forbiddenBackdoor = ['compileUnified', 'V23SpineOutput'].join('');
  assert.equal(
    ownSrc.includes(forbiddenBackdoor),
    false,
    `Zero-backdoor violation: ${path.basename(selfFilePath)} must NEVER import or call ${forbiddenBackdoor} directly`,
  );
}

// ---- Load all 60 templates (17 shipped dist + 43 custom-* on disk) ----
const distTemplates = readDistCatalog().templates;
const customTemplatesRoot = path.resolve(codeRoot, '..', 'assets', 'templates');

function loadAllCustomTemplatesFromDisk() {
  if (!fs.existsSync(customTemplatesRoot)) return [];
  const entries = fs
    .readdirSync(customTemplatesRoot)
    .filter((name) => name.startsWith('custom-') && fs.existsSync(path.join(customTemplatesRoot, name, 'template.json')))
    .sort((a, b) => a.localeCompare(b, 'en'));
  const out = [];
  for (const dirName of entries) {
    const folder = path.join(customTemplatesRoot, dirName);
    const meta = JSON.parse(fs.readFileSync(path.join(folder, 'template.json'), 'utf8'));
    const verPath = path.join(folder, 'versions', `${meta.version}.json`);
    const tpl = JSON.parse(fs.readFileSync(verPath, 'utf8'));
    out.push({ template: tpl, filesDir: path.join(folder, 'files') });
  }
  return out;
}

const customTemplateEntries = loadAllCustomTemplatesFromDisk();
const customTemplates = customTemplateEntries.map((entry) => entry.template);
const all60Templates = [...distTemplates, ...customTemplates];

const assetBaseByTemplateId = new Map();
for (const tpl of distTemplates) {
  assetBaseByTemplateId.set(tpl.templateId, path.join(templateAssetRoot, tpl.templateId, tpl.version));
}
for (const { template, filesDir } of customTemplateEntries) {
  assetBaseByTemplateId.set(template.templateId, filesDir);
}

function readAssetBytes(templateId, relativePath) {
  const baseDir = assetBaseByTemplateId.get(templateId);
  if (!baseDir) throw new Error(`Unknown templateId in E2E loader: ${templateId}`);
  const fullPath = path.join(baseDir, ...relativePath.split('/'));
  return new Uint8Array(fs.readFileSync(fullPath));
}

// ---- Minimal virtual ESM shims for browser-only leaf adapters (IndexedDB, WebGL, HTTP fetch) ----
// Note: `src/modules/reskin/templateFiles.ts` runs 100% UNSHIMMED on top of `readTemplateAsset`!
const memRuns = new Map();
const memBlobs = new Map();
globalThis.__RESKIN_V23_E2E_STORAGE__ = { memRuns, memBlobs };
globalThis.__RESKIN_V23_E2E_TEMPLATES__ = {
  allTemplates: all60Templates,
  readAssetBytes,
};

function dataModuleUrl(jsSource) {
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(jsSource)}`;
}

const storageShimUrl = dataModuleUrl(`
import { normalizeRun } from ${JSON.stringify(pathToFileURL(path.resolve(codeRoot, 'src/modules/reskin/core/revisions.ts')).href)};
import {
  getBudgetReservationById,
  listBudgetReservations,
  upsertBudgetReservation,
} from ${JSON.stringify(pathToFileURL(path.resolve(codeRoot, 'src/modules/reskin/budgetLedger.ts')).href)};
const { memRuns, memBlobs } = globalThis.__RESKIN_V23_E2E_STORAGE__;
export const blobKey = {
  reference: (runId) => \`\${runId}:reference\`,
  referenceThumb: (runId) => \`\${runId}:reference-thumb\`,
  weaponReference: (runId) => \`\${runId}:weapon-reference\`,
  companionReference: (runId, assetId) => \`\${runId}:companion-reference:\${assetId}\`,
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
export async function saveBudgetReservation(reservation) { await upsertBudgetReservation(structuredClone(reservation)); }
export async function getBudgetReservation(reservationId) { return getBudgetReservationById(reservationId); }
export async function listStoredBudgetReservations(runId) { return listBudgetReservations(runId ? { runId } : undefined); }
`);

const templateLibraryShimUrl = dataModuleUrl(`
const { allTemplates } = globalThis.__RESKIN_V23_E2E_TEMPLATES__;
export async function findCurrentTemplate(templateId) {
  return allTemplates.find((t) => t.templateId === templateId) ?? null;
}
export async function findRunTemplate(templateId, version) {
  return allTemplates.find((t) => t.templateId === templateId && (!version || t.version === version)) ?? null;
}
`);

const staticRepoShimUrl = dataModuleUrl(`
const { readAssetBytes } = globalThis.__RESKIN_V23_E2E_TEMPLATES__;
export async function readTemplateAsset(template, relativePath) {
  const bytes = readAssetBytes(template.templateId, relativePath);
  return new Blob([bytes]);
}
export async function loadTemplateRuntime() {
  throw new Error('WEBGL_RUNTIME_NOT_USED');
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
  constructor() { throw new Error('WEBGL_NOT_USED'); }
}
export const RenderTexture = { create() { throw new Error('WEBGL_NOT_USED'); } };
`);

const noopCaptureShimUrl = dataModuleUrl(`
export async function captureSpineFrame() { throw new Error('WEBGL_CAPTURE_NOT_USED'); }
export async function captureSpineFrameWithSnapshot() { throw new Error('WEBGL_CAPTURE_NOT_USED'); }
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
  [path.resolve(codeRoot, 'src/modules/reskin/templateLibrary'), templateLibraryShimUrl],
  [path.resolve(codeRoot, 'src/modules/template-index/staticTemplateRepository'), staticRepoShimUrl],
  [path.resolve(codeRoot, 'src/modules/image-processing/browserImageInput'), browserImageInputShimUrl],
  [path.resolve(codeRoot, 'src/modules/frame-capture/browserCapture'), noopCaptureShimUrl],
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
    const inReskinTree = parentPath.startsWith(`${reskinModuleRoot}${path.sep}`);
    if (inReskinTree && specifier.startsWith('.')) {
      const targetNoExt = path.resolve(path.dirname(parentPath), specifier).replace(/\.(?:tsx?|mjs|js)$/u, '');
      const shimUrl = runnerShimByTarget.get(targetNoExt);
      if (shimUrl) return { url: shimUrl, shortCircuit: true };
    }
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

// ---- Pixi Spine 3.8 Runtime (keep `document` undefined so `capture.ts` uses pure-CPU fallback) ----
globalThis.self ??= globalThis;
const quietErr = console.error;
console.error = (...args) => {
  if (!String(args[0]).includes('3.8.75 is deprecated')) quietErr(...args);
};
const npm = (...parts) => pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', ...parts)).href;
const spine = await import(npm('@pixi-spine', 'runtime-3.8', 'lib', 'index.mjs'));
const spineBase = await import(npm('@pixi-spine', 'base', 'lib', 'index.mjs'));
spineBase.settings.yDown = false;

// ---- Real Production Modules Under Test ----
const { decodeStrictRgbaPng } = await import('../src/modules/image-processing/pngCodec.ts');
const { decodeBrowserRgbaPng, encodeBrowserRgbaPng } = await import('../src/modules/image-processing/browserPngCodec.ts');
const { parseAtlasText } = await import('../src/modules/reskin/core/atlasWrite.ts');
const { isHead } = await import('../src/modules/reskin/core/bodyParts.ts');
const { fakeDesignSheet } = await import('../src/modules/reskin/core/designSheet.ts');
const { circularHueDistanceDeg, harmonizeTextureOklab, srgbToOklch } = await import('../src/modules/reskin/core/effectHarmonizer.ts');
const { fakeRepaintFreeSheet } = await import('../src/modules/reskin/core/freePart.ts');
const { layInto } = await import('../src/modules/reskin/core/headPicture.ts');
const { createImage, parseHexColor, writeRect } = await import('../src/modules/reskin/core/image.ts');
const { renderPhantomReferencePose } = await import('../src/modules/reskin/core/phantomSplit.ts');
const { chineseSlotLabelOf } = await import('../src/modules/reskin/core/slotLabels.ts');
const { fakePoseImage } = await import('../src/modules/reskin/core/poseImage.ts');
const { RESKIN_PRESETS } = await import('../src/modules/reskin/core/presets.generated.ts');
const { resizeRgba } = await import('../src/modules/reskin/core/resample.ts');
const { extractRegionFromAtlasDoc } = await import('../src/modules/reskin/core/sharedLrSplit.ts');
const { buildTemplateDna } = await import('../src/modules/reskin/core/templateDna.ts');
const { fakeRepaintWeapon, fitWeaponInto } = await import('../src/modules/reskin/core/weaponImage.ts');
const { analyzeWeaponTarget, auditWeaponRigidity } = await import('../src/modules/reskin/core/weaponSkeleton.ts');
const { executeAutoAdvancePipeline } = await import('../src/modules/reskin/core/autoAdvance.ts');
const {
  companionAiPoseGuideOf,
  companionTemplateGuideOf,
  computeCompanionCanonicalViewport,
  detectPhantomHeadMaskPlan,
} = await import('../src/modules/reskin/runner/capture.ts');
const { imageCache } = await import('../src/modules/reskin/runner/state.ts');
const { setNeuralProbabilityPredictor } = await import('../src/modules/reskin/mattingClient.ts');
const { readSkel, refString } = await import('../src/modules/reskin/skel/codec.ts');
const { compileWorkflowPrompt, STYLE_LOCK_PROMPT, WORKFLOW_REFERENCE_RULE_VERSION } = await import('../src/modules/workflow-generation/prompts.ts');
const { fitsReskinShape } = await import('../src/modules/workflow-generation/reskinReferenceShapes.ts');
const {
  canReshapeWeaponInMode,
  estimateReskinRequestBudget,
  resolveTemplateDnaForPlan,
  summarizeRunRequestBreakdown,
} = await import('../src/modules/reskin/requestPlan.ts');
const {
  buildComposerPromptPreviews,
  buildComposerReviewImages,
  buildPoseReviewImages,
  buildPoseStepPromptPreview,
  buildRepaintPromptPreviews,
  buildRepaintReviewImages,
  buildSheetsReviewImages,
  buildSheetsStepPromptPreviews,
} = await import('../src/modules/reskin/promptPreview.ts');
const { resolveEntryReviewBlobs } = await import('../src/workbench/reskin/promptPreviewHelpers.ts');
const runner = await import('../src/modules/reskin/runner.ts');

setNeuralProbabilityPredictor(createNodeOnnxProbabilityPredictor(codeRoot));

// ---- Verification & Decoding Helpers ----

function makeThemedCharacterBlob(primaryRgb = [238, 182, 42], accentRgb = [38, 198, 220]) {
  const img = createImage(180, 240, [0, 0, 0, 0]);
  for (let y = 18; y < 222; y += 1) {
    for (let x = 34; x < 146; x += 1) {
      const isCrownOrTrim = y < 44 || y >= 176 || x < 48 || x >= 132;
      const isFace = y >= 44 && y < 82 && x >= 66 && x < 114;
      const rgb = isFace ? [242, 212, 190] : isCrownOrTrim ? accentRgb : primaryRgb;
      img.rgba.set([...rgb, 255], (y * 180 + x) * 4);
    }
  }
  return new Blob([encodeBrowserRgbaPng(img)], { type: 'image/png' });
}

async function blobBytes(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

async function sha256OfBlob(blob) {
  const bytes = await blobBytes(blob);
  return `sha256-${crypto.createHash('sha256').update(bytes).digest('hex')}`;
}

async function decodeStraightBlob(blob) {
  const bytes = await blobBytes(blob);
  const decoded = decodeStrictRgbaPng(bytes, { alphaMode: 'straight' });
  return { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) };
}

function decodePmaBytes(pngBytes) {
  const decoded = decodeStrictRgbaPng(pngBytes, { alphaMode: 'associated' });
  return { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) };
}

function loadOriginalTemplateBundle(template) {
  const runtime = template.runtimeSets[0];
  const skelBytes = readAssetBytes(template.templateId, runtime.skeletonPath);
  const atlasText = new TextDecoder().decode(readAssetBytes(template.templateId, runtime.atlasPath));
  const pagesPma = runtime.pages.map((p) => decodePmaBytes(readAssetBytes(template.templateId, p.relativePath)));
  const parsedAtlas = parseAtlasText(atlasText);
  const originals = new Map();
  for (const part of runtime.parts) {
    let img = null;
    if (part.originalRelativePath) {
      try {
        const raw = readAssetBytes(template.templateId, part.originalRelativePath);
        const dec = decodeStrictRgbaPng(raw, { alphaMode: 'straight' });
        if (dec.width === part.region.originalWidth && dec.height === part.region.originalHeight) {
          img = { width: dec.width, height: dec.height, rgba: new Uint8Array(dec.rgba) };
        }
      } catch {
        img = null;
      }
    }
    if (!img) img = extractRegionFromAtlasDoc(parsedAtlas, pagesPma, part.regionName);
    if (img) originals.set(part.regionName, img);
  }
  return { skelBytes, atlasText, pagesPma, parsedAtlas, originals };
}

async function decodeRuntimeFromView(view, template, origBundle) {
  assert.ok(view.runtime, `view.runtime must exist for ${template.templateId}`);
  const skelBytes = view.runtime.skeleton ?? origBundle.skelBytes;
  const atlasText = view.runtime.atlasText ?? origBundle.atlasText;
  const parsedAtlas = parseAtlasText(atlasText);
  const pagesPma = [];
  for (const page of parsedAtlas.pages) {
    const blob = view.runtime.pages?.[page.name] ?? Object.values(view.runtime.pages ?? {})[0];
    assert.ok(blob, `Missing runtime page blob for ${page.name}`);
    pagesPma.push(decodePmaBytes(await blobBytes(blob)));
  }
  return { skelBytes, atlasText, parsedAtlas, pagesPma };
}

function decodeRuntimeFromZip(zipFiles, template) {
  const runtime = template.runtimeSets[0];
  const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
  const skelName = baseName(runtime.skeletonPath);
  const atlasName = baseName(runtime.atlasPath);
  const skelBytes = zipFiles[skelName];
  const atlasBytes = zipFiles[atlasName];
  assert.ok(skelBytes, `Exported ZIP must contain ${skelName} (got keys: ${Object.keys(zipFiles).join(', ')})`);
  assert.ok(atlasBytes, `Exported ZIP must contain ${atlasName}`);
  const atlasText = new TextDecoder().decode(atlasBytes);
  const parsedAtlas = parseAtlasText(atlasText);
  const pagesPma = parsedAtlas.pages.map((p) => {
    const png = zipFiles[p.name];
    assert.ok(png, `Exported ZIP must contain atlas page ${p.name}`);
    return decodePmaBytes(png);
  });
  const manifestBytes = zipFiles['manifest.json'];
  const manifest = manifestBytes ? JSON.parse(new TextDecoder().decode(manifestBytes)) : null;
  return { skelBytes, atlasText, parsedAtlas, pagesPma, manifest };
}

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
      callback({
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
      });
    },
    null,
  );
  const loader = new spine.AtlasAttachmentLoader(atlas);
  const skeletonData = new spine.SkeletonBinary(loader).readSkeletonData(skelBytes);
  const skeleton = new spine.Skeleton(skeletonData);
  skeleton.setToSetupPose();
  skeleton.updateWorldTransform();
  return { atlas, skeletonData, skeleton, parsedAtlas: parsed };
}

function applyPixiAnimation(skeleton, animName, timeSeconds) {
  const anim = skeleton.data.findAnimation(animName);
  assert.ok(anim, `Animation ${animName} must exist`);
  skeleton.setToSetupPose();
  anim.apply(skeleton, 0, timeSeconds, false, [], 1, 0, 0);
  skeleton.updateWorldTransform();
  return anim;
}

/** Measures foreground bounds of an image (either non-transparent pixels or pixels differing from corner background). */
function foregroundBoundsOf(image) {
  const cornerAlpha = image.rgba[3];
  const bgR = image.rgba[0];
  const bgG = image.rgba[1];
  const bgB = image.rgba[2];
  let minX = image.width;
  let minY = image.height;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  let chromaSum = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const at = (y * image.width + x) * 4;
      const a = image.rgba[at + 3];
      const isFg = cornerAlpha < 245
        ? a >= 24
        : a >= 24 && Math.max(
          Math.abs(image.rgba[at] - bgR),
          Math.abs(image.rgba[at + 1] - bgG),
          Math.abs(image.rgba[at + 2] - bgB),
        ) > 14;
      if (!isFg) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      count += 1;
      chromaSum += srgbToOklch(image.rgba[at], image.rgba[at + 1], image.rgba[at + 2]).C;
    }
  }
  if (count === 0) {
    return { count: 0, x: 0, y: 0, width: 0, height: 0, meanChroma: 0 };
  }
  return {
    count,
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    meanChroma: chromaSum / count,
  };
}

/** Measures non-transparent pixel diff ratio & mean RGB / OKLCh hue between baseline and compiled atlas region. */
function compareRegionPixels(origImg, outImg) {
  assert.ok(origImg && outImg, 'Both original and output region images must exist');
  const alignedOrig = (origImg.width === outImg.width && origImg.height === outImg.height)
    ? origImg
    : resizeRgba(origImg, outImg.width, outImg.height);
  let activeCount = 0;
  let changedCount = 0;
  let channelDiffSum = 0;
  for (let i = 0; i < outImg.rgba.length; i += 4) {
    const aOrig = alignedOrig.rgba[i + 3];
    const aOut = outImg.rgba[i + 3];
    if (aOrig < 24 && aOut < 24) continue;
    activeCount += 1;
    const dr = Math.abs(outImg.rgba[i] - alignedOrig.rgba[i]);
    const dg = Math.abs(outImg.rgba[i + 1] - alignedOrig.rgba[i + 1]);
    const db = Math.abs(outImg.rgba[i + 2] - alignedOrig.rgba[i + 2]);
    const da = Math.abs(aOut - aOrig);
    const maxDelta = Math.max(dr, dg, db, da);
    channelDiffSum += (dr + dg + db) / 3;
    if (maxDelta >= 12) changedCount += 1;
  }
  return {
    activeCount,
    changedCount,
    changedRatio: activeCount > 0 ? changedCount / activeCount : 0,
    meanRgbDelta: activeCount > 0 ? channelDiffSum / activeCount : 0,
    origHue: dominantChromaticHueOf(origImg),
    outHue: dominantChromaticHueOf(outImg),
  };
}

function dominantChromaticHueOf(image) {
  let cosSum = 0;
  let sinSum = 0;
  let count = 0;
  for (let i = 0; i < image.rgba.length; i += 4) {
    if (image.rgba[i + 3] < 64) continue;
    const lch = srgbToOklch(image.rgba[i], image.rgba[i + 1], image.rgba[i + 2]);
    if (lch.C < 0.035 || lch.L > 0.93 || lch.L < 0.08) continue;
    const rad = (lch.h * Math.PI) / 180;
    cosSum += lch.C * Math.cos(rad);
    sinSum += lch.C * Math.sin(rad);
    count += 1;
  }
  if (count === 0) return null;
  return ((Math.atan2(sinSum, cosSum) * 180) / Math.PI + 360) % 360;
}

function collectBoneSubtreeSet(skeletonData, rootBoneIndex) {
  const set = new Set([rootBoneIndex]);
  let added = true;
  while (added) {
    added = false;
    for (const b of skeletonData.bones) {
      if (b.parent && set.has(b.parent.index) && !set.has(b.index)) {
        set.add(b.index);
        added = true;
      }
    }
  }
  return set;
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

await runTests({
  syncDnaAndPreSubmissionParityAcrossAll60Templates() {
    assert.equal(distTemplates.length, 17, `Expected 17 dist templates, found ${distTemplates.length}`);
    assert.ok(customTemplates.length >= 43, `Expected at least 43 custom-* templates on disk, found ${customTemplates.length}`);
    assert.equal(all60Templates.length, distTemplates.length + customTemplates.length);

    // 1. Synchronous `resolveTemplateDnaForPlan(template)` (0 extra args) + 60/60 live `analyzeWeaponTarget` & `buildTemplateDna` 0-drift parity!
    for (const tpl of all60Templates) {
      const dna = resolveTemplateDnaForPlan(tpl);
      assert.ok(dna, `resolveTemplateDnaForPlan(${tpl.templateId}) must return non-null TemplateDnaV23 synchronously with 0 extra args`);
      assert.equal(dna.schemaVersion, '2.3', `${tpl.templateId} DNA schemaVersion must be '2.3'`);
      assert.equal(dna.templateId, tpl.templateId, `${tpl.templateId} DNA templateId mismatch`);
      assert.ok(dna.primaryEntity.regions.length > 0, `${tpl.templateId} primaryEntity must have active regions`);
      assert.ok(Array.isArray(dna.contactConstraints), `${tpl.templateId} DNA must carry contactConstraints[]`);
      assert.equal(
        typeof dna.primaryEntity.activation.referenceFrame.sampleTime.cacheKeyToken,
        'string',
        `${tpl.templateId} primary reference sampleTime must carry cacheKeyToken`,
      );
    }

    for (const tpl of distTemplates) {
      const preset = RESKIN_PRESETS[tpl.templateId];
      assert.ok(preset && preset.templateDna, `RESKIN_PRESETS[${tpl.templateId}] must include templateDna`);
      const skelBytes = readAssetBytes(tpl.templateId, tpl.runtimeSets[0].skeletonPath);
      const shippedTpl = { ...tpl, custom: undefined };
      const liveWeapon = analyzeWeaponTarget(shippedTpl, skelBytes);
      const liveDna = buildTemplateDna(shippedTpl, readSkel(skelBytes));
      assert.equal(JSON.stringify(preset.weapon), JSON.stringify(liveWeapon), `[dist ${tpl.templateId}] persisted weapon must match live analyzeWeaponTarget (0 drift)`);
      assert.equal(JSON.stringify(preset.templateDna), JSON.stringify(liveDna), `[dist ${tpl.templateId}] persisted templateDna must match live buildTemplateDna (0 drift)`);
    }
    for (const { template: tpl } of customTemplateEntries) {
      const skelBytes = readAssetBytes(tpl.templateId, tpl.runtimeSets[0].skeletonPath);
      const liveWeapon = auditWeaponRigidity(tpl, skelBytes).result;
      const meta = JSON.parse(fs.readFileSync(path.join(customTemplatesRoot, tpl.templateId, 'template.json'), 'utf8'));
      const templateKey = `${meta.code ?? ''}${meta.name ?? ''}` || tpl.templateId;
      const liveDna = buildTemplateDna(
        {
          ...tpl,
          templateId: tpl.templateId,
          templateKey,
          custom: { ...tpl.custom, name: meta.name, code: meta.code },
        },
        readSkel(skelBytes),
        {
          rigProfile: tpl.custom?.rigProfile,
          overrides: tpl.custom?.templateDnaOverrides ?? null,
        },
      );
      assert.equal(JSON.stringify(tpl.custom?.weapon ?? null), JSON.stringify(liveWeapon), `[custom ${tpl.templateId}] persisted weapon must match live auditWeaponRigidity (0 drift)`);
      assert.equal(JSON.stringify(tpl.custom?.templateDna ?? null), JSON.stringify(liveDna), `[custom ${tpl.templateId}] persisted templateDna must match live buildTemplateDna (0 drift)`);
    }

    // 2. Pre-submission `estimateReskinRequestBudget` & `buildComposerPromptPreviews` parity on `502 魔神司马懿` (`custom-c512e00e16e6`)
    const tpl502 = customTemplates.find((t) => t.templateId === 'custom-c512e00e16e6');
    assert.ok(tpl502, '502 魔神司马懿 (custom-c512e00e16e6) must exist');

    const budget502 = estimateReskinRequestBudget({
      template: tpl502,
      partMode: 'free',
      withDesign: true,
    });
    assert.equal(budget502.designRequests, 1, '502 budget must include 1 design request');
    assert.equal(budget502.companionPoseRequests, 1, '502 budget must include 1 phantom companion-pose request');
    const totalBudgetedPoses = budget502.prePlan
      ? budget502.prePlan.protagonistPoseRequests + budget502.prePlan.companionPoseRequests
      : budget502.poseRequests;
    assert.equal(totalBudgetedPoses, 2, `502 budget must plan 2 total pose requests (protagonist + phantom), got ${totalBudgetedPoses}`);
    assert.ok(
      budget502.poseRequests === 2 || (budget502.poseRequests === 1 && budget502.companionPoseRequests === 1),
      `502 poseRequests=${budget502.poseRequests}, companionPoseRequests=${budget502.companionPoseRequests}`,
    );
    assert.equal(budget502.virtualLrSplitCount, 0, '502 single-sided foot meshes (liveBothSides=false) must NOT waste virtual L/R slots under auto_dna');
    assert.ok(budget502.prePlan, '502 budget must attach Stage A prePlan');
    assert.equal(budget502.optionalCompletionRange[0], 0);
    assert.equal(
      budget502.optionalCompletionRange[1],
      3,
      `502 optionalCompletionRange[1] covering all 41 phantom slices must be 3, got ${budget502.optionalCompletionRange[1]}`,
    );
    assert.equal(
      budget502.maxTotal,
      budget502.minTotal + budget502.optionalCompletionRange[1],
      `502 maxTotal (${budget502.maxTotal}) must equal minTotal (${budget502.minTotal}) + optionalCompletionRange[1] (${budget502.optionalCompletionRange[1]})`,
    );

    // Genuine dual-mounted LRshare rig (`程远志` `custom-1b68af3659fc`) splits L/R under UI defaults (0 extra flags)!
    const tplCyz = customTemplates.find((t) => t.templateId === 'custom-1b68af3659fc');
    assert.ok(tplCyz, '程远志 (custom-1b68af3659fc) must exist');
    const budgetCyz = estimateReskinRequestBudget({
      template: tplCyz,
      partMode: 'free',
      withDesign: true,
    });
    assert.ok(budgetCyz.virtualLrSplitCount >= 2, `程远志 default budget must split dual-mounted LRshare pairs (got ${budgetCyz.virtualLrSplitCount})`);
    const cyzPreSlots = budgetCyz.prePlan.protagonistSheets.flatMap((s) => s.slots.map((sl) => sl.regionName));
    for (const expectedVirtual of ['zjiao__LR_L', 'zjiao__LR_R']) {
      assert.ok(cyzPreSlots.includes(expectedVirtual), `程远志 Stage A protagonistSheets must include ${expectedVirtual}`);
    }

    const previews502 = buildComposerPromptPreviews({
      template: tpl502,
      userPrompt: '金甲神将',
      partMode: 'free',
      withDesign: true,
      autoAdvance: true,
      hasWeaponReference: false,
    });
    const designItems = previews502.items.filter((i) => i.outputKind === 'reskin-design');
    const poseItems = previews502.items.filter((i) => i.outputKind === 'reskin-pose' || i.outputKind === 'reskin-pose-master');
    const sheetItems = previews502.items.filter((i) => i.outputKind === 'reskin-sheet-free' || i.outputKind === 'reskin-sheet');
    assert.equal(designItems.length, 1, '502 composer preview must have 1 design item');
    assert.equal(poseItems.length, 2, `502 composer preview must have 2 pose items (protagonist + phantom), got ${poseItems.length}: ${poseItems.map((i) => i.slotKey).join(', ')}`);
    assert.notEqual(poseItems[0].finalPrompt, poseItems[1].finalPrompt, 'Protagonist pose and phantom companion-pose prompts must be distinct');
    assert.ok(
      poseItems.some((p) => /法相|魂体|守护/u.test(p.finalPrompt)),
      'Phantom companion-pose preview prompt must explicitly instruct redrawing the guardian phantom/avatar',
    );
    assert.ok(sheetItems.length >= budget502.prePlan.protagonistSheets.length + 1, `502 composer preview must include protagonist free sheets + phantom completion sheet(s), got ${sheetItems.length}`);
    const previewCompletionItems = previews502.items.filter((i) => i.slotKey?.startsWith('phantom-completion:'));
    assert.equal(
      previewCompletionItems.length,
      budget502.optionalCompletionRange[1],
      `502 composer preview must include ${budget502.optionalCompletionRange[1]} phantom-completion preview item(s)`,
    );
    const roleSourceKind = {
      'reskin-target-character': 'uploaded',
      'reskin-target-weapon': 'uploaded',
      'reskin-target-companion': 'uploaded',
      'reskin-part-reference': 'uploaded',
      'reskin-design-sheet': 'generated',
      'reskin-pose-image': 'generated',
      'reskin-assembly-guide': 'composed',
      'reskin-mannequin-guide': 'composed',
      'reskin-parts-sheet': 'composed',
      'reskin-weapon-canvas': 'composed',
      'reskin-style-anchor': 'composed',
    };
    for (const item of previews502.items) {
      const refs = item.images.map((img, idx) => ({
        imageId: `img-${idx}`,
        version: 'v1',
        sha256: `sha256-${String(idx + 1).padStart(64, '0')}`,
        roles: [img.role],
        sourceKind: roleSourceKind[img.role] ?? 'generated',
        artifactRef: 'pending',
      }));
      assert.equal(fitsReskinShape(item.outputKind, refs), true, `Composer preview item ${item.slotKey} (${item.outputKind}) must satisfy fitsReskinShape`);
    }

    console.log(
      `  [${all60Templates.length}/${all60Templates.length} DNA Sync] dist=${distTemplates.length} custom=${customTemplates.length}; 502 budget: min=${budget502.minTotal} max=${budget502.maxTotal} poses=${totalBudgetedPoses} lrVirtual=${budget502.virtualLrSplitCount} optCompletion=[0,${budget502.optionalCompletionRange[1]}] previewItems=${previews502.items.length}`,
    );
  },

  async stepByStepZeroBackdoorUiJourneyOn502SimaYiAndLiveHostIsolation() {
    const tpl502 = customTemplates.find((t) => t.templateId === 'custom-c512e00e16e6');
    assert.ok(tpl502, '502 魔神司马懿 must exist');
    const orig502 = loadOriginalTemplateBundle(tpl502);
    const dna502 = resolveTemplateDnaForPlan(tpl502);
    const phantomComp = dna502.companions.find((c) => c.kind === 'phantom_avatar');
    assert.ok(phantomComp, '502 DNA must expose phantom_avatar companion');
    const phantomAssetId = phantomComp.assetId;

    const goldCyanCharBlob = makeThemedCharacterBlob([240, 184, 38], [34, 202, 224]);

    // 1. Exact browser UI-default `prepareReskinRun` call — ZERO extra backdoor config flags!
    let rec = await runner.prepareReskinRun({
      template: tpl502,
      reference: goldCyanCharBlob,
      userPrompt: '金甲苍龙神将，背后金色苍龙神魔魂体法相',
      choice: null,
      fake: true,
      design: true,
      partMode: 'free',
    });
    assert.equal(rec.checkpoint, 'design');

    // 2. `generateDesign` -> `acceptDesign` -> `drawPose`
    rec = await runner.generateDesign(rec.runId, null, () => undefined);
    assert.equal(rec.requests[0].status, 'received');
    rec = await runner.acceptDesign(rec.runId);
    assert.equal(rec.checkpoint, 'pose');

    rec = await runner.drawPose(rec.runId, '', null, () => undefined);
    assert.equal(rec.checkpoint, 'pose');

    const initialPoseReqs = rec.requests
      .map((r, idx) => ({ r, idx }))
      .filter(({ r }) => r.kind === 'pose' && r.status === 'received');
    assert.equal(initialPoseReqs.length, 2, `drawPose on 502 must generate 2 received pose requests, got ${initialPoseReqs.length}`);

    const protagPoseEntry = initialPoseReqs.find(({ r }) => r.trackRole !== 'companion-pose');
    const phantomPoseEntry = initialPoseReqs.find(({ r }) => r.trackRole === 'companion-pose');
    assert.ok(protagPoseEntry, 'Must have protagonist pose request');
    assert.ok(phantomPoseEntry, 'Must have companion-pose phantom request');
    assert.equal(phantomPoseEntry.r.trackEntityId, phantomAssetId);
    assert.equal(rec.pose, null, 'Before acceptPose, record.pose remains null awaiting Step 2 confirmation');
    assert.equal(rec.companionPoses?.[phantomAssetId], phantomPoseEntry.idx, 'record.companionPoses[phantomAssetId] populated');
    assert.ok(protagPoseEntry.r.finalPrompt && phantomPoseEntry.r.finalPrompt, 'Both pose requests must record finalPrompt');
    assert.notEqual(protagPoseEntry.r.finalPrompt, phantomPoseEntry.r.finalPrompt, 'Protagonist and phantom pose prompts must be distinct');

    // 3. `loadReskinRunView(rec.runId)` at `checkpoint === 'pose'` -> 2 distinct isolated `poseTracks`!
    const poseView = await runner.loadReskinRunView(rec.runId);
    assert.ok(Array.isArray(poseView.poseTracks), 'poseView.poseTracks must be populated');
    assert.equal(poseView.poseTracks.length, 2, `Expected 2 poseTracks on 502, got ${poseView.poseTracks.length}`);

    const trackProtag = poseView.poseTracks[0];
    const trackPhantom = poseView.poseTracks[1];
    assert.equal(trackProtag.chosenIndex, protagPoseEntry.idx, 'Protagonist track chosenIndex points to protagonist pose request');
    assert.equal(trackPhantom.chosenIndex, phantomPoseEntry.idx, 'Phantom track chosenIndex points to companion-pose request');
    assert.equal(trackPhantom.entityId, phantomAssetId);
    assert.equal(trackPhantom.kind, 'phantom_avatar');
    assert.ok(trackProtag.poseTemplate && trackPhantom.poseTemplate, 'Both tracks must expose isolated poseTemplate guides');
    assert.ok(trackProtag.poseImage && trackPhantom.poseImage, 'Both tracks must expose generated poseImage blobs');

    const protagTplSha = await sha256OfBlob(trackProtag.poseTemplate);
    const phantomTplSha = await sha256OfBlob(trackPhantom.poseTemplate);
    assert.notEqual(protagTplSha, phantomTplSha, 'Protagonist and phantom poseTemplate guide blobs must be distinct');

    const protagPoseShaBefore = await sha256OfBlob(trackProtag.poseImage);
    const phantomPoseShaBefore = await sha256OfBlob(trackPhantom.poseImage);
    assert.notEqual(protagPoseShaBefore, phantomPoseShaBefore, 'Protagonist and phantom generated poseImage blobs must be distinct');

    const protagBounds = foregroundBoundsOf(await decodeStraightBlob(trackProtag.poseTemplate));
    const phantomBounds = foregroundBoundsOf(await decodeStraightBlob(trackPhantom.poseTemplate));
    assert.ok(protagBounds.count > 1000 && phantomBounds.count > 1000, 'Both isolated poseTemplate guides must contain visible foreground');
    // Isolated standing humanoid protagonist is narrower in aspect (width/height < phantom spread-arm giant) and has smaller foreground pixel area!
    const protagAspect = protagBounds.width / protagBounds.height;
    const phantomAspect = phantomBounds.width / phantomBounds.height;
    assert.ok(
      protagBounds.count < phantomBounds.count || protagBounds.width < phantomBounds.width || protagAspect < phantomAspect,
      `Track 1 isolated protagonist bounds (${protagBounds.width}x${protagBounds.height}, px=${protagBounds.count}) must differ from Track 2 giant spread-arm phantom (${phantomBounds.width}x${phantomBounds.height}, px=${phantomBounds.count})`,
    );
    assert.notDeepEqual(
      [protagBounds.x, protagBounds.y, protagBounds.width, protagBounds.height, protagBounds.count],
      [phantomBounds.x, phantomBounds.y, phantomBounds.width, phantomBounds.height, phantomBounds.count],
    );

    if (trackPhantom.poseAiGuide) {
      const aiGuideBounds = foregroundBoundsOf(await decodeStraightBlob(trackPhantom.poseAiGuide));
      assert.ok(
        aiGuideBounds.meanChroma < 0.045,
        `Phantom poseAiGuide must be desaturated cool plaster gray so old purple color never bleeds (meanChroma=${aiGuideBounds.meanChroma.toFixed(4)})`,
      );
    }

    // Verify `buildPoseStepPromptPreview` supports per-track companion pose preview
    const phantomStepPreview = buildPoseStepPromptPreview({
      record: rec,
      note: '魂体改成青金火焰',
      hasExtraReference: false,
      backgroundColor: '#22aa88',
      trackEntityId: phantomAssetId,
      companion: { assetId: phantomAssetId, kind: phantomComp.kind, label: phantomComp.label },
    });
    assert.ok(/法相|魂体|守护/u.test(phantomStepPreview.finalPrompt), 'Step 2 companion pose prompt preview must target phantom track');

    // 4. Per-track reroll `drawPose(..., phantomAssetId)` updates ONLY `record.companionPoses[phantomAssetId]` without clobbering `record.pose`!
    const prevProtagPoseIdx = rec.pose;
    const prevPhantomPoseIdx = rec.companionPoses[phantomAssetId];
    rec = await runner.drawPose(
      rec.runId,
      '魂体改成青金火焰',
      null,
      () => undefined,
      undefined,
      null,
      null,
      null,
      phantomAssetId,
    );
    assert.equal(rec.pose, prevProtagPoseIdx, 'Per-track phantom reroll must NOT clobber record.pose');
    assert.notEqual(rec.companionPoses?.[phantomAssetId], prevPhantomPoseIdx, 'Per-track phantom reroll must advance record.companionPoses[phantomAssetId]');
    const allPoseReqsAfterReroll = rec.requests.filter((r) => r.kind === 'pose');
    assert.equal(allPoseReqsAfterReroll.length, 3, 'Per-track reroll must queue & receive strictly 1 new companion-pose request');
    const rerolledReq = rec.requests[rec.companionPoses[phantomAssetId]];
    assert.equal(rerolledReq.trackRole, 'companion-pose');
    assert.equal(rerolledReq.trackEntityId, phantomAssetId);
    assert.equal(rerolledReq.status, 'received');
    assert.equal(rerolledReq.note, '魂体改成青金火焰');

    const poseViewAfterReroll = await runner.loadReskinRunView(rec.runId);
    assert.equal(poseViewAfterReroll.poseTracks[0].chosenIndex, protagPoseEntry.idx, 'Protagonist track chosenIndex untouched after phantom reroll');
    assert.equal(poseViewAfterReroll.poseTracks[0].poses.length, 1, 'Protagonist track still has strictly 1 pose candidate');
    assert.equal(await sha256OfBlob(poseViewAfterReroll.poseTracks[0].poseImage), protagPoseShaBefore, 'Protagonist poseImage bytes untouched after phantom reroll');
    assert.equal(poseViewAfterReroll.poseTracks[1].poses.length, 2, 'Phantom track now lists 2 pose candidates');
    assert.equal(poseViewAfterReroll.poseTracks[1].chosenIndex, rec.companionPoses[phantomAssetId]);

    // 5. `acceptPose` -> `generateReskinRun` -> `loadReskinRunView` -> local `kl_*` repaint -> `exportReskinRunZip`
    rec = await runner.acceptPose(rec.runId);
    assert.equal(rec.checkpoint, 'sheets');
    assert.equal(rec.pose, protagPoseEntry.idx, 'acceptPose locks record.pose to protagonist pose index (never phantom reroll index!)');

    const waveSheets = rec.requests.filter((r) => r.kind === 'sheet');
    const protagSheets = waveSheets.filter((r) => !r.trackRole || r.trackRole === 'protagonist');
    const phantomCompletionSheets = waveSheets.filter((r) => r.trackRole === 'phantom-completion');
    assert.ok(protagSheets.length >= 1, 'Must plan protagonist free sheets');
    assert.ok(phantomCompletionSheets.length >= 1, 'Must plan phantom-completion sheet(s) for occluded/intermittent phantom strips');

    const protagPlannedSlots = protagSheets.flatMap((r) => r.plan.slots.map((s) => s.regionName));
    const completionPlannedSlots = phantomCompletionSheets.flatMap((r) => r.plan.slots.map((s) => s.regionName));
    for (const singleFoot of ['z_zuojiao', 'z_youjiao']) {
      assert.ok(protagPlannedSlots.includes(singleFoot), `502 single-sided foot ${singleFoot} stays single on protagonist sheet`);
      assert.equal(protagPlannedSlots.includes(`${singleFoot}__LR_L`), false, `502 ${singleFoot} must not false-positive split into __LR_L`);
    }
    assert.ok(completionPlannedSlots.includes('kl_fa6'), `phantom-completion sheets must include kl_fa6 (got ${completionPlannedSlots.join(', ')})`);
    for (const phantomOnlyRegion of ['yidai1', 'yidai2', 'yidai3', 'yidai4', 'z_houfa']) {
      assert.equal(
        protagPlannedSlots.includes(phantomOnlyRegion),
        false,
        `Phantom subtree region ${phantomOnlyRegion} must NOT leak onto small protagonist sheet`,
      );
    }

    const breakdown = summarizeRunRequestBreakdown(rec);
    assert.ok(breakdown.paidPoseCount >= 3, `summarizeRunRequestBreakdown must count companion-pose requests (paidPoseCount=${breakdown.paidPoseCount})`);

    const step3Previews = buildSheetsStepPromptPreviews({ record: rec, template: tpl502 });
    assert.equal(step3Previews.length, waveSheets.length, 'Step 3 prompt previews must cover every protagonist & phantom-completion sheet');

    rec = await runner.generateReskinRun(rec.runId, null, () => undefined);
    assert.equal(rec.checkpoint, 'generated');
    assert.equal(rec.errorCode, null);

    let view = await runner.loadReskinRunView(rec.runId);
    assert.ok(view.runtime?.skeleton && view.runtime?.atlasText, 'Compiled runtime override must be active on 502');

    // Assert `view.parts` includes phantom/companion parts with topology-inferred Chinese names & `trackKind`!
    const partByNameInView = new Map(view.parts.map((p) => [p.regionName, p]));
    for (const expectedPhantomPart of ['kl_3', 'kl_4', 'kl_12', 'kl_13', 'kl_31', 'kl_33', 'kl_34', 'kl_35', 'kl_81', 'kl_fa6', 'yidai3']) {
      const partEntry = partByNameInView.get(expectedPhantomPart);
      assert.ok(partEntry, `view.parts must expose phantom part ${expectedPhantomPart} for Step 4 inspection & local repaint`);
      assert.equal(partEntry.trackKind, 'phantom_avatar', `${expectedPhantomPart} must carry trackKind='phantom_avatar' for Step 4 entity filter`);
      const asciiLbl = view.slotLabels?.[expectedPhantomPart] ?? '';
      const zhLbl = chineseSlotLabelOf(asciiLbl);
      assert.ok(/[\u4e00-\u9fff]/u.test(zhLbl), `${expectedPhantomPart} (${asciiLbl}) must translate to Chinese, got "${zhLbl}"`);
    }
    assert.equal(chineseSlotLabelOf(view.slotLabels.kl_3), '法相头部');
    assert.equal(chineseSlotLabelOf(view.slotLabels.kl_12), '法相左手部');
    assert.equal(chineseSlotLabelOf(view.slotLabels.kl_13), '法相左小臂');
    assert.equal(chineseSlotLabelOf(view.slotLabels.kl_33), '法相右耳饰');
    assert.equal(chineseSlotLabelOf(view.slotLabels.kl_34), '法相左耳饰');
    assert.equal(chineseSlotLabelOf(view.slotLabels.kl_81), '法相备用手部');

    // Verify switching a phantom part to ORIGINAL_VERSION (-1), downloading it, and switching back works with 0 errors!
    const kl12PrevVersion = partByNameInView.get('kl_12').current;
    await runner.chooseReskinPartVersion(rec.runId, 'kl_12', -1);
    const kl12OrigDownload = await runner.reskinPartPicture(rec.runId, 'kl_12');
    const kl12OrigImg = await decodeStraightBlob(kl12OrigDownload);
    const kl12ExpectedScale = rec.outputScale ?? 1;
    assert.equal(kl12OrigImg.width, orig502.originals.get('kl_12').width * kl12ExpectedScale, 'Downloaded kl_12 original keeps exact UV * outputScale width');
    assert.equal(kl12OrigImg.height, orig502.originals.get('kl_12').height * kl12ExpectedScale, 'Downloaded kl_12 original keeps exact UV * outputScale height');
    await runner.chooseReskinPartVersion(rec.runId, 'kl_12', kl12PrevVersion);

    // Test user slot rename (`setReskinSlotLabel`) + local repaint on `kl_4` (UV-projected phantom torso) via `repaintReskinParts`!
    await runner.setReskinSlotLabel(rec.runId, 'kl_4', '法相胸甲');
    const runtimeBeforeRepaint = await decodeRuntimeFromView(view, tpl502, orig502);
    const kl4BeforeRepaint = extractRegionFromAtlasDoc(runtimeBeforeRepaint.parsedAtlas, runtimeBeforeRepaint.pagesPma, 'kl_4');
    const kl4OpaqueBefore = foregroundBoundsOf(kl4BeforeRepaint);
    const repaintOut = await runner.repaintReskinParts(
      rec.runId,
      { regions: ['kl_4'], note: '法相胸甲改成璀璨青金龙鳞', choice: null },
      () => undefined,
    );
    assert.equal(repaintOut.errorCode, null, `repaintReskinParts on kl_4 failed: ${repaintOut.errorCode}`);
    assert.deepEqual(repaintOut.failedRegions, []);
    const kl4RepaintReq = repaintOut.record.requests.at(-1);
    assert.equal(kl4RepaintReq?.plan?.slots?.[0]?.label, 'PH CH-ARM', 'Custom slot label must propagate into phantom local repaint plan');
    view = await runner.loadReskinRunView(rec.runId);

    const zipBlob = await runner.exportReskinRunZip(rec.runId);
    const zipFiles = unzipSync(await blobBytes(zipBlob));

    const viewBundle = await decodeRuntimeFromView(view, tpl502, orig502);
    const zipBundle = decodeRuntimeFromZip(zipFiles, tpl502);
    assert.equal(zipBundle.manifest?.differentialQa?.criticalCount ?? 0, 0, 'Exported manifest differentialQa must have 0 critical issues');
    assert.equal(zipBundle.manifest?.differentialQa?.pixiCrossChecked, true, 'Exported manifest differentialQa must cross-check in Pixi Spine 3.8');
    assert.equal(typeof zipBundle.manifest?.differentialQa?.maxPixiWorldDiff, 'number', 'maxPixiWorldDiff must be numeric when pixiCrossChecked=true');
    assert.ok(zipBundle.manifest.differentialQa.maxPixiWorldDiff <= 0.01, `502 maxPixiWorldDiff must be <= 0.01, got ${zipBundle.manifest.differentialQa.maxPixiWorldDiff}`);

    // Verify `kl_4` updated after `repaintReskinParts` AND did NOT shrink inside its 214x351 UV box!
    const kl4AfterRepaint = extractRegionFromAtlasDoc(viewBundle.parsedAtlas, viewBundle.pagesPma, 'kl_4');
    assert.ok(compareRegionPixels(kl4BeforeRepaint, kl4AfterRepaint).changedRatio > 0.05, 'repaintReskinParts must update kl_4 in compiled output');
    const kl4OpaqueAfter = foregroundBoundsOf(kl4AfterRepaint);
    assert.ok(
      kl4OpaqueAfter.width >= kl4OpaqueBefore.width * 0.92 && kl4OpaqueAfter.height >= kl4OpaqueBefore.height * 0.92,
      `Free-mode repainted phantom part kl_4 must NOT shrink from padding (${kl4OpaqueBefore.width}x${kl4OpaqueBefore.height} -> ${kl4OpaqueAfter.width}x${kl4OpaqueAfter.height})`,
    );

    // Verify BOTH `view.runtime` AND exported `.zip` carry genuinely redrawn protagonist, UV phantom, completion phantom, LRshare feet, magic flames, & preserved wuqibing!
    const origDoc502 = readSkel(orig502.skelBytes);
    const origPixi502 = buildPixiRuntime(orig502.skelBytes, orig502.atlasText, orig502.pagesPma);

    for (const [bundleLabel, bundle] of [['view.runtime', viewBundle], ['export.zip', zipBundle]]) {
      // (a) Protagonist regions (`s_tou`, `z_shenti`, `z_yaodai`, `z_qunbai`) updated
      for (const protagRegion of ['s_tou', 'z_shenti', 'z_yaodai', 'z_qunbai']) {
        const outImg = extractRegionFromAtlasDoc(bundle.parsedAtlas, bundle.pagesPma, protagRegion);
        const diff = compareRegionPixels(orig502.originals.get(protagRegion), outImg);
        assert.ok(
          diff.changedRatio > 0.15 && diff.meanRgbDelta > 10,
          `[${bundleLabel}] Protagonist region ${protagRegion} must have updated non-template pixels (changedRatio=${diff.changedRatio.toFixed(3)}, dRgb=${diff.meanRgbDelta.toFixed(1)})`,
        );
      }

      // (b) UV-projected phantom regions (`kl_3`, `kl_4`, `z_houfa`) AND `phantom-completion` regions (`kl_fa6`, `kl_81`) updated & shifted away from original purple!
      for (const phantomRegion of ['kl_3', 'kl_4', 'z_houfa', 'kl_fa6', 'kl_81']) {
        const outImg = extractRegionFromAtlasDoc(bundle.parsedAtlas, bundle.pagesPma, phantomRegion);
        const diff = compareRegionPixels(orig502.originals.get(phantomRegion), outImg);
        assert.ok(
          diff.changedRatio > 0.20 && diff.meanRgbDelta > 12,
          `[${bundleLabel}] Phantom region ${phantomRegion} must be redrawn, NOT untouched purple template (changedRatio=${diff.changedRatio.toFixed(3)}, dRgb=${diff.meanRgbDelta.toFixed(1)})`,
        );
        if (diff.origHue !== null && diff.outHue !== null) {
          assert.ok(
            circularHueDistanceDeg(diff.origHue, diff.outHue) > 25,
            `[${bundleLabel}] Phantom region ${phantomRegion} hue must shift away from original purple (${diff.origHue.toFixed(1)}° -> ${diff.outHue.toFixed(1)}°)`,
          );
        }
      }

      // (c) Phantom flame/aura regions (`kl_7`, `kl_8`, `kl_9`, `kl_51`) shifted hue away from purple!
      for (const flameRegion of ['kl_7', 'kl_8', 'kl_9', 'kl_51']) {
        const outImg = extractRegionFromAtlasDoc(bundle.parsedAtlas, bundle.pagesPma, flameRegion);
        const diff = compareRegionPixels(orig502.originals.get(flameRegion), outImg);
        assert.ok(diff.changedRatio > 0.20, `[${bundleLabel}] Flame region ${flameRegion} must shift away from original purple`);
      }

      // (d) Single-sided feet (`z_zuojiao`, `z_youjiao`) mount cleanly in `@pixi-spine/runtime-3.8` without false-positive `_L`/`_R` duplication!
      const outPixi = buildPixiRuntime(bundle.skelBytes, bundle.atlasText, bundle.pagesPma);
      applyPixiAnimation(outPixi.skeleton, 'idle', 0);
      const leftFootAtt = outPixi.skeleton.slots[51].getAttachment();
      const rightFootAtt = outPixi.skeleton.slots[53].getAttachment();
      assert.ok(leftFootAtt && rightFootAtt, `[${bundleLabel}] Both foot slots 51 & 53 mounted in Pixi Spine 3.8 idle`);

      // (e) `wuqibing` preserved 100% of its original `SkelMesh` vertices & `skill1` `deform` keyframes (`0` drift in Pixi Spine 3.8)!
      const outDoc = readSkel(bundle.skelBytes);
      const origWpnSlot = origDoc502.skins[0].slots.find((g) => g.slot === 43);
      const outWpnSlot = outDoc.skins[0].slots.find((g) => g.slot === 43);
      const origMesh = origWpnSlot.entries.find((e) => refString(origDoc502, e.key) === 'wuqibing').attachment;
      const outMesh = outWpnSlot.entries.find((e) => refString(outDoc, e.key) === 'wuqibing').attachment;
      assert.equal(outMesh.type, 'mesh');
      assert.deepEqual(outMesh.uvs, origMesh.uvs, `[${bundleLabel}] wuqibing SkelMesh uvs 100% preserved`);
      assert.deepEqual(outMesh.triangles, origMesh.triangles, `[${bundleLabel}] wuqibing SkelMesh triangles 100% preserved`);
      assert.deepEqual(outMesh.vertices, origMesh.vertices, `[${bundleLabel}] wuqibing SkelMesh vertices/weights 100% preserved`);

      const origSkill1 = origDoc502.animations.find((a) => a.name === 'skill1');
      const outSkill1 = outDoc.animations.find((a) => a.name === 'skill1');
      const origDeform43 = origSkill1.deform[0]?.slots.find((s) => s.slot === 43)?.attachments[0]?.frames;
      const outDeform43 = outSkill1.deform[0]?.slots.find((s) => s.slot === 43)?.attachments[0]?.frames;
      assert.ok(origDeform43 && origDeform43.length > 0, '502 skill1 must have wuqibing deform keyframes');
      assert.deepEqual(outDeform43, origDeform43, `[${bundleLabel}] wuqibing skill1 deform keyframes 100% preserved`);

      let maxPixiDeformDrift = 0;
      let activeMeshChecks = 0;
      const skill1Dur = outPixi.skeletonData.findAnimation('skill1').duration;
      for (let step = 0; step <= 20; step += 1) {
        const t = (skill1Dur * step) / 20;
        applyPixiAnimation(origPixi502.skeleton, 'skill1', t);
        applyPixiAnimation(outPixi.skeleton, 'skill1', t);
        for (const wpnSlotIdx of [43, 44]) {
          const attA = origPixi502.skeleton.slots[wpnSlotIdx].getAttachment();
          const attB = outPixi.skeleton.slots[wpnSlotIdx].getAttachment();
          assert.equal(Boolean(attA), Boolean(attB), `[${bundleLabel}] wuqibing slot ${wpnSlotIdx} visibility at skill1@${t.toFixed(3)}s must match 1:1`);
          if (!attA) continue;
          assert.ok(attA instanceof spine.MeshAttachment && attB instanceof spine.MeshAttachment);
          activeMeshChecks += 1;
          const va = new Float32Array(attA.worldVerticesLength);
          const vb = new Float32Array(attB.worldVerticesLength);
          attA.computeWorldVertices(origPixi502.skeleton.slots[wpnSlotIdx], 0, va.length, va, 0, 2);
          attB.computeWorldVertices(outPixi.skeleton.slots[wpnSlotIdx], 0, vb.length, vb, 0, 2);
          for (let k = 0; k < va.length; k += 1) {
            maxPixiDeformDrift = Math.max(maxPixiDeformDrift, Math.abs(va[k] - vb[k]));
          }
        }
      }
      assert.ok(activeMeshChecks >= 5, `[${bundleLabel}] skill1 must evaluate active wuqibing MeshAttachment across multiple keyframes (checked=${activeMeshChecks})`);
      assert.ok(maxPixiDeformDrift <= 1e-5, `[${bundleLabel}] wuqibing Pixi Spine 3.8 skill1 deform drift must be 0 (got ${maxPixiDeformDrift})`);
    }

    // 6. Verify `harmonizeEffects` OKLab hue shift on true `dna.effectRegions` (`502 魔神司马懿-tx`, `custom-a915980432d6`) with ZERO extra flags (survived 2x SHARP_SCALE!)
    const tpl502Tx = customTemplates.find((t) => t.templateId === 'custom-a915980432d6');
    assert.ok(tpl502Tx, '502 魔神司马懿-tx (custom-a915980432d6) must exist');
    const orig502Tx = loadOriginalTemplateBundle(tpl502Tx);
    let txRec = await runner.prepareReskinRun({
      template: tpl502Tx,
      reference: makeThemedCharacterBlob([244, 188, 36], [230, 152, 28]),
      userPrompt: '纯金圣甲神将与金色火焰法相',
      choice: null,
      fake: true,
      design: true,
      partMode: 'free',
    });
    txRec = await runner.generateDesign(txRec.runId, null, () => undefined);
    txRec = await runner.acceptDesign(txRec.runId);
    txRec = await runner.drawPose(txRec.runId, '', null, () => undefined);
    txRec = await runner.acceptPose(txRec.runId);
    txRec = await runner.generateReskinRun(txRec.runId, null, () => undefined);
    const txView = await runner.loadReskinRunView(txRec.runId);
    const txBundle = await decodeRuntimeFromView(txView, tpl502Tx, orig502Tx);
    for (const effName of ['eff/pifeng0001', 'eff/atk/zhang']) {
      const outEff = extractRegionFromAtlasDoc(txBundle.parsedAtlas, txBundle.pagesPma, effName);
      const effDiff = compareRegionPixels(orig502Tx.originals.get(effName), outEff);
      assert.ok(
        effDiff.origHue !== null && effDiff.outHue !== null && circularHueDistanceDeg(effDiff.origHue, effDiff.outHue) > 40,
        `502-tx effect ${effName} must shift OKLab hue away from original purple (${effDiff.origHue?.toFixed(1)}° -> ${effDiff.outHue?.toFixed(1)}°, outputScale=${txRec.outputScale})`,
      );
    }

    // 7. Live Provider Host (`fake: false`) 2048x2048 (2K) verification + VLM Pose QA Track-Scoped Reroll on `502 魔神司马懿`:
    //    - Provider returns `2048×2048` (`2K`) pose images (`0.00px` viewport scale drift, `>= 25` UV-extracted phantom regions, NOT `8`!)
    //    - `deps.auditPose` fails Track 2 phantom once -> `autoAdvance` rerolls ONLY Track 2 (`companion-pose`) while leaving Track 1
    //      protagonist pose untouched, and `phantom-completion` attaches the NEW fixed 2K `companion-pose` SHA-256!
    const comp1024Setup = computeCompanionCanonicalViewport(tpl502, origDoc502, phantomComp, orig502.originals, 1024);
    const vp1024 = comp1024Setup.viewport;
    {
      const vp2048 = computeCompanionCanonicalViewport(tpl502, origDoc502, phantomComp, orig502.originals, { width: 2048, height: 2048 }).viewport;
      assert.ok(
        Math.abs(vp2048.scale - 2 * vp1024.scale) <= 1e-9,
        `2K companion viewport scale (${vp2048.scale}) must equal 2 * 1K scale (${2 * vp1024.scale}) with 0.00px drift`,
      );
      for (const sampleWorld of [[-220, 420], [0, 260], [220, 50]]) {
        const p1 = [
          vp1024.worldToImage[0] * sampleWorld[0] + vp1024.worldToImage[4],
          vp1024.worldToImage[3] * sampleWorld[1] + vp1024.worldToImage[5],
        ];
        const p2 = [
          vp2048.worldToImage[0] * sampleWorld[0] + vp2048.worldToImage[4],
          vp2048.worldToImage[3] * sampleWorld[1] + vp2048.worldToImage[5],
        ];
        const pxDrift = Math.hypot(p2[0] - 2 * p1[0], p2[1] - 2 * p1[1]);
        assert.ok(pxDrift <= 1e-6, `2K phantom UV projection must have 0.00px drift vs 2x 1K guide (got ${pxDrift}px)`);
      }
    }

    const capabilities = {
      maxReferenceCount: 4,
      supportedSizes: ['1024x1024', '1536x1024', '1024x1536', '2048x2048'],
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
    const hostRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsk-v23-ui-e2e-host-'));
    const shaHex = (bytes) => `sha256-${crypto.createHash('sha256').update(bytes).digest('hex')}`;
    const issuedHostCalls = [];
    let phantomCompanionDrawSeq = 0;

    const host = createLocalWorkflowGenerationHost({
      root: hostRoot,
      templateRoot: hostRoot,
      validateSelection: async () => capabilities,
      executeProvider: async (_session, input) => {
        input.markProviderIssued();
        const req = input.request;
        const currentRec = [...memRuns.values()].find((r) => `reskin-${r.runId}` === req.projectId);
        const matchIdx = currentRec.requests.findIndex((r) => r.operationId === req.operationId);
        const matchReq = currentRec.requests[matchIdx];
        issuedHostCalls.push({
          requestIndex: matchIdx,
          outputKind: req.outputKind,
          trackRole: matchReq?.trackRole ?? 'protagonist',
          trackEntityId: matchReq?.trackEntityId ?? null,
          refShas: req.references.map((r) => ({ role: r.roles[0], sha256: r.sha256 })),
        });

        const charDecoded = decodeBrowserRgbaPng(await blobBytes(goldCyanCharBlob));
        const charImg = { width: charDecoded.width, height: charDecoded.height, rgba: new Uint8Array(charDecoded.rgba) };
        const bgHex = req.parameters.backgroundColor || '#22cc44';
        let outImg;
        if (req.outputKind === 'reskin-design') {
          outImg = fakeDesignSheet(charImg, null, bgHex);
        } else if (req.outputKind === 'reskin-pose' || req.outputKind === 'reskin-pose-master') {
          if (matchReq?.trackRole === 'companion-pose') {
            phantomCompanionDrawSeq += 1;
            // Render a genuine 2048x2048 (2K) solid-background phantom pose directly from 2 * vp1024 (pure 2x upscale of the 1024x1024 guide)!
            // Distinct hues on draw #1 (cyan 196°) vs VLM reroll #2 (emerald-cyan 168°) guarantee distinct SHA-256 hashes.
            const targetHue = phantomCompanionDrawSeq === 1 ? 196 : 168;
            const harmonizedOriginals = new Map();
            const phantomRegionSet = new Set(phantomComp.activeRegions);
            for (const [rName, origImg] of orig502.originals) {
              harmonizedOriginals.set(
                rName,
                phantomRegionSet.has(rName)
                  ? harmonizeTextureOklab(origImg, { primary: { L: 0.76, C: 0.145, h: targetHue } })
                  : origImg,
              );
            }
            const refSample = comp1024Setup.isolation.referenceFrame.sampleTime;
            const rendered2K = renderPhantomReferencePose(origDoc502, harmonizedOriginals, {
              phantomSlots: comp1024Setup.isolation.visibleSlotIndices,
              animation: refSample.animation,
              timeSeconds: refSample.effectiveTimeSeconds,
              canvasWidth: 2048,
              canvasHeight: 2048,
              viewport: {
                worldToImage: vp1024.worldToImage.map((v) => v * 2),
                canvasWidth: 2048,
                canvasHeight: 2048,
              },
              backgroundRgba: [...parseHexColor(bgHex), 255],
            });
            outImg = rendered2K.image;
          } else {
            const guideBytes = input.resolveArtifact(req.references[0].artifactRef).bytes;
            const guideDec = decodeBrowserRgbaPng(new Uint8Array(guideBytes));
            const pose1K = fakePoseImage(
              { width: guideDec.width, height: guideDec.height, rgba: new Uint8Array(guideDec.rgba) },
              charImg,
              bgHex,
            );
            outImg = resizeRgba(pose1K, 2048, 2048);
          }
          assert.equal(outImg.width, 2048);
          assert.equal(outImg.height, 2048);
        } else if (req.outputKind === 'reskin-sheet-free' || req.outputKind === 'reskin-sheet') {
          const sheetBlob = memBlobs.get(`${currentRec.runId}:sheet:${matchIdx}`);
          const sheetDec = decodeBrowserRgbaPng(await blobBytes(sheetBlob));
          const placeholders = new Set([
            ...Object.keys(matchReq?.freeParts ?? {}),
            ...(matchReq?.plan.slots ?? []).map((s) => s.regionName).filter((name) => isHead(tpl502, name)),
          ]);
          outImg = fakeRepaintFreeSheet(
            { width: sheetDec.width, height: sheetDec.height, rgba: new Uint8Array(sheetDec.rgba) },
            bgHex,
            placeholders,
            matchReq.plan,
          );
        } else {
          throw new Error(`Unexpected outputKind on 502 live Host test: ${req.outputKind}`);
        }
        return { bytes: encodeBrowserRgbaPng(outImg) };
      },
    });

    const dispatch = (method, pathname, body, searchParams = new URLSearchParams()) =>
      host.dispatch({ method, pathname: `/api/local-workflow-generation${pathname}`, body, searchParams, sessionHash: 'v23-e2e-session' });

    const hostDeps = {
      pollMs: 5,
      async prepare(input) {
        const uploadedRefs = [];
        for (const ref of input.references) {
          const bytes = await blobBytes(ref.blob);
          const up = await dispatch('POST', '/references', {
            projectId: input.projectId,
            reference: { imageId: ref.imageId, version: ref.version, sha256: ref.sha256, sourceKind: ref.sourceKind, roles: ref.roles },
            base64: Buffer.from(bytes).toString('base64'),
          });
          assert.equal(up.status, 200, `Host rejected reference for ${input.outputKind}: ${JSON.stringify(up.body)}`);
          uploadedRefs.push(up.body);
        }
        const operationId = `op-${crypto.randomUUID()}`;
        return {
          schemaVersion: 'workflow-generation-1',
          operationId,
          projectId: input.projectId,
          outputKind: input.outputKind,
          intent: 'new',
          userPrompt: input.userPrompt,
          correctionPrompt: '',
          ...(input.customFinalPrompt ? { customFinalPrompt: input.customFinalPrompt } : {}),
          ...(input.reskinStylePrompt ? { reskinStylePrompt: input.reskinStylePrompt } : {}),
          finalPrompt: compileWorkflowPrompt({
            outputKind: input.outputKind,
            references: uploadedRefs,
            userPrompt: input.userPrompt,
            correctionPrompt: '',
            ...(input.customFinalPrompt ? { customFinalPrompt: input.customFinalPrompt } : {}),
            ...(input.reskinStylePrompt ? { reskinStylePrompt: input.reskinStylePrompt } : {}),
            richness: 'standard',
            handheldScope: 'include',
            parameters: input.parameters,
            ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
          }),
          styleLockPrompt: STYLE_LOCK_PROMPT,
          styleLockVersion: 'short-style-4.8.1',
          styleLockHash: shaHex(Buffer.from(STYLE_LOCK_PROMPT)),
          styleLockSent: false,
          splitRuleId: null,
          richness: 'standard',
          handheldScope: 'include',
          ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
          ruleHash: shaHex(Buffer.from('reskin')),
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
        assert.equal(res.status, 200, `Host rejected ${frozen.outputKind}: ${JSON.stringify(res.body)}`);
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
          const dl = await dispatch('GET', `/requests/${receipt.generationId}/outputs/${out.outputIndex}`, undefined, new URLSearchParams({ projectId: receipt.projectId }));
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

    try {
      const liveStart = await runner.prepareReskinRun({
        template: tpl502,
        reference: goldCyanCharBlob,
        userPrompt: '青金仙尊，背后巨型青金守护法相',
        choice: modelChoice,
        fake: false,
        design: true,
        partMode: 'free',
        autoAdvance: true,
      });
      const auditedPoseLog = [];
      let failedTrack2Once = false;
      const autoRes = await executeAutoAdvancePipeline({
        runId: liveStart.runId,
        choice: modelChoice,
        isStopped: () => false,
        isDeleted: () => false,
        onStepUpdate: () => undefined,
        onRecordChanged: () => undefined,
        deps: {
          getRun: (id) => (memRuns.has(id) ? Promise.resolve(structuredClone(memRuns.get(id))) : Promise.resolve(undefined)),
          generateDesign: (id, ch, prog, customPrompt) => runner.generateDesign(id, ch, prog, hostDeps, customPrompt),
          acceptDesign: (id) => runner.acceptDesign(id),
          drawPose: (id, note, ch, prog, customPrompt, targetTrackEntityId, customPrompts) =>
            runner.drawPose(id, note, ch, prog, hostDeps, null, customPrompt, null, targetTrackEntityId, customPrompts),
          auditPose: async (id, poseIndex) => {
            const cur = memRuns.get(id);
            const poseReq = cur?.requests[poseIndex];
            auditedPoseLog.push({
              poseIndex,
              trackRole: poseReq?.trackRole ?? 'protagonist',
              trackEntityId: poseReq?.trackEntityId ?? null,
            });
            if (poseReq?.trackRole === 'companion-pose' && !failedTrack2Once) {
              failedTrack2Once = true;
              return {
                status: 'fail',
                summary: '法相魂体双翼对称度不足',
                fixPrompt: 'PHANTOM_ONLY_REROLL_FIX_2K',
                checkedAt: new Date().toISOString(),
                modelId: 'vlm-mock',
              };
            }
            return {
              status: 'pass',
              summary: '同姿势验收通过',
              fixPrompt: '',
              checkedAt: new Date().toISOString(),
              modelId: 'vlm-mock',
            };
          },
          acceptPose: (id) => runner.acceptPose(id),
          generateReskinRun: (id, ch, prog, customPrompts) => runner.generateReskinRun(id, ch, prog, hostDeps, customPrompts),
          setReskinCheckpoint: (id, to) => runner.setReskinCheckpoint(id, to),
          setReskinMeta: (id, patch) => runner.setReskinMeta(id, patch),
        },
      });
      assert.equal(autoRes.status, 'reached-preview', `Live 2K Host autoAdvance on 502 failed: ${JSON.stringify(autoRes)}`);

      const liveRec = await memRuns.get(liveStart.runId);
      const livePoseReqs = liveRec.requests
        .map((r, idx) => ({ r, idx }))
        .filter(({ r }) => r.kind === 'pose');
      assert.equal(livePoseReqs.length, 3, `Expected 3 pose requests (1 protag + 1 failed phantom + 1 rerolled phantom), got ${livePoseReqs.length}`);
      assert.notEqual(livePoseReqs[0].r.trackRole, 'companion-pose', 'Pose #1 is protagonist');
      assert.equal(livePoseReqs[1].r.trackRole, 'companion-pose', 'Pose #2 is initial phantom');
      assert.equal(livePoseReqs[2].r.trackRole, 'companion-pose', 'Pose #3 is track-scoped phantom reroll (NEVER protagonist!)');
      assert.equal(livePoseReqs[2].r.trackEntityId, phantomAssetId);
      assert.equal(livePoseReqs[2].r.note, 'PHANTOM_ONLY_REROLL_FIX_2K');
      assert.equal(livePoseReqs[0].r.note, '', 'Protagonist pose was NEVER polluted by phantom VLM fixPrompt');
      assert.equal(liveRec.pose, livePoseReqs[0].idx, 'Track 1 protagonist pose index remained untouched');
      assert.equal(liveRec.companionPoses?.[phantomAssetId], livePoseReqs[2].idx, 'record.companionPoses[assetId] points to the NEW fixed 2K phantom pose');
      assert.equal(auditedPoseLog.length, 3, `Both protagonist and initial+rerolled phantom tracks must be audited (got ${JSON.stringify(auditedPoseLog)})`);

      const protag2KBlob = memBlobs.get(`${liveStart.runId}:result:${liveRec.pose}`);
      const initialPhantom2KBlob = memBlobs.get(`${liveStart.runId}:result:${livePoseReqs[1].idx}`);
      const fixedPhantom2KBlob = memBlobs.get(`${liveStart.runId}:result:${liveRec.companionPoses[phantomAssetId]}`);
      const fixedPhantom2KImg = await decodeStraightBlob(fixedPhantom2KBlob);
      assert.equal(fixedPhantom2KImg.width, 2048, 'Live Host phantom pose must be 2048px wide (2K)');
      assert.equal(fixedPhantom2KImg.height, 2048, 'Live Host phantom pose must be 2048px tall (2K)');

      const liveProtagPoseSha = await sha256OfBlob(protag2KBlob);
      const initialPhantomPoseSha = await sha256OfBlob(initialPhantom2KBlob);
      const fixedPhantomPoseSha = await sha256OfBlob(fixedPhantom2KBlob);
      assert.notEqual(liveProtagPoseSha, fixedPhantomPoseSha);
      assert.notEqual(initialPhantomPoseSha, fixedPhantomPoseSha);

      // Verify 2048x2048 (2K) UV projection extracted >= 25 phantom regions directly (NOT 8!), with only ~14 completion slots!
      const liveCompletionReqs = liveRec.requests.filter((r) => r.kind === 'sheet' && r.trackRole === 'phantom-completion');
      const liveCompletionSlots = new Set(liveCompletionReqs.flatMap((r) => r.plan.slots.map((s) => s.regionName)));
      const uvExtracted2KCount = phantomComp.activeRegions.filter((r) => !liveCompletionSlots.has(r)).length;
      assert.ok(
        uvExtracted2KCount >= 25,
        `2K (2048x2048) phantom UV alignment must extract >= 25 phantom regions (NOT 8!), got uvExtracted=${uvExtracted2KCount}, completion=${liveCompletionSlots.size}`,
      );

      const completionHostCalls = issuedHostCalls.filter((c) => c.trackRole === 'phantom-completion');
      assert.ok(completionHostCalls.length >= 1, 'Live 2K Host run must issue phantom-completion request(s)');
      for (const call of completionHostCalls) {
        const poseRef = call.refShas.find((r) => r.role === 'reskin-pose-image');
        assert.ok(poseRef, 'phantom-completion request must attach reskin-pose-image');
        assert.equal(
          poseRef.sha256,
          fixedPhantomPoseSha,
          'phantom-completion reskin-pose-image MUST be the NEW fixed 2K companion-pose SHA-256 (neither protagonist nor failed phantom #1)!',
        );
      }

      console.log(
        `  [502 E2E + 2K Live Host] poses=2(+1 VLM phantom reroll) 2K_uvExtracted=${uvExtracted2KCount}/41 completion=${liveCompletionSlots.size} viewParts=${view.parts.length} liveHostCalls=${issuedHostCalls.length} wuqibingDrift=0`,
      );
    } finally {
      fs.rmSync(hostRoot, { recursive: true, force: true });
    }
  },

  async endToEndRunnerJourneysOn211ZhurongSummonMountAnd228PangDe() {
    // =========================================================================
    // 3A. `211 祝融` (`custom-06c8ea9a4e97`): protagonist + mount bird (`8:ji`) + dual-instance falcon (`67:niao2zx` & `142:niao2zx2`)
    // =========================================================================
    const tpl211 = customTemplates.find((t) => t.templateId === 'custom-06c8ea9a4e97');
    assert.ok(tpl211, '211 祝融 (custom-06c8ea9a4e97) must exist');
    const orig211 = loadOriginalTemplateBundle(tpl211);
    const dna211 = resolveTemplateDnaForPlan(tpl211);
    assert.equal(dna211.companions.length, 2, '211 祝融 DNA must have 2 companions (mount bird + dual-instance falcon)');

    let rec211 = await runner.prepareReskinRun({
      template: tpl211,
      reference: makeThemedCharacterBlob([44, 198, 128], [238, 184, 46]),
      userPrompt: '翠金南蛮女战神，骑乘金羽巨禽，伴生双翠羽猎鹰',
      choice: null,
      fake: true,
      design: true,
      partMode: 'free',
    });
    rec211 = await runner.generateDesign(rec211.runId, null, () => undefined);
    rec211 = await runner.acceptDesign(rec211.runId);
    rec211 = await runner.drawPose(rec211.runId, '', null, () => undefined);

    const poses211 = rec211.requests.filter((r) => r.kind === 'pose' && r.status === 'received');
    assert.equal(poses211.length, 3, `211 祝融 drawPose must produce 3 poses (protagonist + mount bird + 1 representative falcon), got ${poses211.length}`);
    assert.equal(poses211.filter((r) => r.trackRole === 'companion-pose').length, 2);

    const poseView211 = await runner.loadReskinRunView(rec211.runId);
    assert.equal(poseView211.poseTracks?.length, 3, '211 祝融 Step 2 must expose 3 poseTracks');

    rec211 = await runner.acceptPose(rec211.runId);
    const compSheets211 = rec211.requests.filter((r) => r.kind === 'sheet' && r.trackRole === 'companion-sheet');
    assert.ok(compSheets211.length >= 2, `211 祝融 must plan companion-sheet requests for both mount bird & falcon, got ${compSheets211.length}`);

    rec211 = await runner.generateReskinRun(rec211.runId, null, () => undefined);
    assert.equal(rec211.checkpoint, 'generated');
    assert.equal(rec211.errorCode, null);

    const view211 = await runner.loadReskinRunView(rec211.runId);
    const zip211 = unzipSync(await blobBytes(await runner.exportReskinRunZip(rec211.runId)));
    const bundle211 = decodeRuntimeFromZip(zip211, tpl211);
    const pixi211 = buildPixiRuntime(bundle211.skelBytes, bundle211.atlasText, bundle211.pagesPma);

    assert.equal(pixi211.skeleton.bones[67]?.data.name, 'niao2zx');
    assert.equal(pixi211.skeleton.bones[142]?.data.name, 'niao2zx2');
    const falconSubtreeA = collectBoneSubtreeSet(pixi211.skeletonData, 67);
    const falconSubtreeB = collectBoneSubtreeSet(pixi211.skeletonData, 142);

    for (const [animName, sampleT] of [['idle', 0], ['attack', 0.07]]) {
      applyPixiAnimation(pixi211.skeleton, animName, sampleT);
      const mountedA = pixi211.skeleton.slots.filter((sl) => falconSubtreeA.has(sl.bone.data.index) && sl.getAttachment());
      const mountedB = pixi211.skeleton.slots.filter((sl) => falconSubtreeB.has(sl.bone.data.index) && sl.getAttachment());
      assert.ok(mountedA.length >= 5, `211 falcon instance 67:niao2zx must mount >=5 attachments in ${animName}@${sampleT}s (got ${mountedA.length})`);
      assert.ok(mountedB.length >= 5, `211 falcon instance 142:niao2zx2 must mount >=5 attachments in ${animName}@${sampleT}s (got ${mountedB.length})`);
      for (const slot of [...mountedA, ...mountedB]) {
        const att = slot.getAttachment();
        const regionName = att.path || att.name;
        const outTex = extractRegionFromAtlasDoc(bundle211.parsedAtlas, bundle211.pagesPma, regionName);
        const origTex = orig211.originals.get(regionName);
        assert.ok(outTex && origTex, `211 falcon texture ${regionName} must unpack cleanly`);
        const diff = compareRegionPixels(origTex, outTex);
        assert.ok(
          diff.changedRatio > 0.15,
          `211 falcon ${slot.bone.data.name}/${slot.data.name} (${regionName}) in ${animName} must render updated texture (changedRatio=${diff.changedRatio.toFixed(3)})`,
        );
      }
    }

    // =========================================================================
    // 3B. `主角召唤（白色）` (`custom-434e68bab274`): warhorse captured from `skill_charge2` (`0` horse slots in `idle`) & updated in final output!
    // =========================================================================
    const tplSummon = customTemplates.find((t) => t.templateId === 'custom-434e68bab274');
    assert.ok(tplSummon, '主角召唤（白色） (custom-434e68bab274) must exist');
    const origSummon = loadOriginalTemplateBundle(tplSummon);
    const dnaSummon = resolveTemplateDnaForPlan(tplSummon);
    const horseComp = dnaSummon.companions[0];
    assert.ok(horseComp && horseComp.kind === 'mount');
    assert.equal(horseComp.activation.referenceFrame.sampleTime.animation, 'skill_charge2');

    let recSummon = await runner.prepareReskinRun({
      template: tplSummon,
      reference: makeThemedCharacterBlob([218, 52, 58], [242, 188, 44]),
      userPrompt: '赤金龙骑统帅，召唤赤焰金甲神驹',
      choice: null,
      fake: true,
      design: true,
      partMode: 'free',
    });
    recSummon = await runner.generateDesign(recSummon.runId, null, () => undefined);
    recSummon = await runner.acceptDesign(recSummon.runId);
    recSummon = await runner.drawPose(recSummon.runId, '', null, () => undefined);

    const poseViewSummon = await runner.loadReskinRunView(recSummon.runId);
    assert.equal(poseViewSummon.poseTracks?.length, 2, '主角召唤 Step 2 must expose protagonist + warhorse poseTracks');
    const horseGuideBounds = foregroundBoundsOf(await decodeStraightBlob(poseViewSummon.poseTracks[1].poseTemplate));
    assert.ok(
      horseGuideBounds.count > 4000,
      `Warhorse poseTemplate captured from skill_charge2 must show non-empty horse silhouette (foregroundPx=${horseGuideBounds.count})`,
    );

    recSummon = await runner.acceptPose(recSummon.runId);
    const horseSheetReqs = recSummon.requests.filter((r) => r.kind === 'sheet' && r.trackRole === 'companion-sheet');
    assert.ok(horseSheetReqs.length >= 1, '主角召唤 must plan companion-sheet request(s) for warhorse');
    const plannedHorseSlots = horseSheetReqs.flatMap((r) => r.plan.slots.map((s) => s.regionName));
    assert.equal(plannedHorseSlots.includes('ctm_qxxiaotui'), false, 'static_unmounted ctm_qxxiaotui must be skipped');
    assert.ok(plannedHorseSlots.includes('ctm_an') && plannedHorseSlots.includes('ctm_bozi'), 'Active horse parts must be planned');

    recSummon = await runner.generateReskinRun(recSummon.runId, null, () => undefined);
    assert.equal(recSummon.checkpoint, 'generated');
    assert.equal(recSummon.errorCode, null);

    const zipSummon = unzipSync(await blobBytes(await runner.exportReskinRunZip(recSummon.runId)));
    const bundleSummon = decodeRuntimeFromZip(zipSummon, tplSummon);
    const pixiSummon = buildPixiRuntime(bundleSummon.skelBytes, bundleSummon.atlasText, bundleSummon.pagesPma);
    const horseSlotSet = new Set(horseComp.slotIndices);

    // Verify 0 horse slots active in `idle@0s`
    applyPixiAnimation(pixiSummon.skeleton, 'idle', 0);
    const idleHorseActive = pixiSummon.skeleton.slots.filter(
      (sl, idx) => horseSlotSet.has(idx) && sl.getAttachment() && sl.color.a > 0.01,
    );
    assert.equal(idleHorseActive.length, 0, `主角召唤 idle@0s must have 0 visible horse slots, found ${idleHorseActive.length}`);

    // Verify horse slots mount updated textures during `skill_charge2`!
    applyPixiAnimation(
      pixiSummon.skeleton,
      horseComp.activation.referenceFrame.sampleTime.animation,
      horseComp.activation.referenceFrame.sampleTime.effectiveTimeSeconds,
    );
    const chargeHorseActive = pixiSummon.skeleton.slots.filter(
      (sl, idx) => horseSlotSet.has(idx) && sl.getAttachment() && sl.color.a > 0.05,
    );
    assert.ok(chargeHorseActive.length >= 15, `skill_charge2 must activate warhorse slots (got ${chargeHorseActive.length})`);
    for (const horseRegion of ['ctm_an', 'ctm_bozi', 'ctm_erduo', 'ctm_hqdatui']) {
      const outTex = extractRegionFromAtlasDoc(bundleSummon.parsedAtlas, bundleSummon.pagesPma, horseRegion);
      const diff = compareRegionPixels(origSummon.originals.get(horseRegion), outTex);
      assert.ok(diff.changedRatio > 0.15, `Warhorse region ${horseRegion} must have updated non-template pixels`);
    }

    // =========================================================================
    // 3C. `228 庞德` (`custom-689d765a84a1`): `weaponPolicy: 'auto_theme'` (NO uploaded weapon image!) -> `multi-weapon` `00z_7` & `dun` reshaped!
    // =========================================================================
    const tpl228 = customTemplates.find((t) => t.templateId === 'custom-689d765a84a1');
    assert.ok(tpl228, '228 庞德 (custom-689d765a84a1) must exist');
    const orig228 = loadOriginalTemplateBundle(tpl228);
    assert.equal(canReshapeWeaponInMode(tpl228, 'free'), true, '228 庞德 must support weapon reshaping');

    const budget228 = estimateReskinRequestBudget({
      template: tpl228,
      partMode: 'free',
      withDesign: true,
      hasWeaponReference: false,
      weaponPolicy: 'auto_theme',
    });
    assert.ok(budget228.weaponRequests >= 1, `228 庞德 auto_theme budget must include weapon request(s) without uploaded weapon image (got ${budget228.weaponRequests})`);

    const preview228 = buildComposerPromptPreviews({
      template: tpl228,
      userPrompt: '苍蓝金甲神将',
      partMode: 'free',
      withDesign: true,
      autoAdvance: true,
      hasWeaponReference: false,
      weaponPolicy: 'auto_theme',
    });
    assert.ok(
      preview228.items.some((i) => i.outputKind === 'reskin-weapon'),
      '228 庞德 auto_theme composer preview must include reskin-weapon preview item(s) without uploaded weapon image',
    );

    let rec228 = await runner.prepareReskinRun({
      template: tpl228,
      reference: makeThemedCharacterBlob([46, 118, 224], [240, 188, 48]),
      userPrompt: '苍蓝金甲重装战神，配巨型斩马金刀与玄铁龙纹盾',
      choice: null,
      fake: true,
      design: true,
      partMode: 'free',
      weaponPolicy: 'auto_theme',
    });
    assert.equal(Boolean(rec228.hasWeaponReference), false, '228 auto_theme run has NO uploaded weaponReference');

    rec228 = await runner.generateDesign(rec228.runId, null, () => undefined);
    rec228 = await runner.acceptDesign(rec228.runId);
    rec228 = await runner.drawPose(rec228.runId, '', null, () => undefined);
    rec228 = await runner.acceptPose(rec228.runId);

    const multiWpnReqs = rec228.requests.filter((r) => r.kind === 'weapon' && r.trackRole === 'multi-weapon');
    const plannedWpnRegions = multiWpnReqs.flatMap((r) => r.plan.slots.map((s) => s.regionName)).sort();
    assert.deepEqual(plannedWpnRegions, ['00z_7', 'dun'], '228 庞德 auto_theme must plan multi-weapon requests for both 00z_7 and dun');

    rec228 = await runner.generateReskinRun(rec228.runId, null, () => undefined);
    assert.equal(rec228.checkpoint, 'generated');
    assert.equal(rec228.errorCode, null);
    assert.ok(
      multiWpnReqs.every((_, idx) => rec228.requests.filter((r) => r.kind === 'weapon')[idx].status === 'received'),
      'Both multi-weapon requests on 228 庞德 must be received',
    );

    // Verify `.skel.bytes` ALREADY rewrote rigid weapon attachments immediately after `generateReskinRun`,
    // then also exercise Step 4 weapon scale (`{ size: 125, turn: 0 }`) and verify 125% grip-coupled reshape in Pixi Spine!
    const preSliderView228 = await runner.loadReskinRunView(rec228.runId);
    assert.ok(preSliderView228.runtime?.skeleton, '228 庞德 must emit reshaped skeleton immediately after generateReskinRun');
    assert.equal(
      Buffer.from(preSliderView228.runtime.skeleton).equals(Buffer.from(orig228.skelBytes)),
      false,
      '228 庞德 initial generateReskinRun .skel.bytes must rewrite rigid RegionAttachments for 00z_7 and dun',
    );

    await runner.setReskinWeapon(rec228.runId, { size: 125, turn: 0 });
    const view228 = await runner.loadReskinRunView(rec228.runId);
    const zip228 = unzipSync(await blobBytes(await runner.exportReskinRunZip(rec228.runId)));
    const bundle228 = decodeRuntimeFromZip(zip228, tpl228);

    assert.equal(
      Buffer.from(bundle228.skelBytes).equals(Buffer.from(orig228.skelBytes)),
      false,
      '228 庞德 compiled .skel.bytes must rewrite rigid RegionAttachment geometry for reshaped 00z_7 and dun',
    );

    const origPixi228 = buildPixiRuntime(orig228.skelBytes, orig228.atlasText, orig228.pagesPma);
    const outPixi228 = buildPixiRuntime(bundle228.skelBytes, bundle228.atlasText, bundle228.pagesPma);
    applyPixiAnimation(origPixi228.skeleton, 'idle', 0);
    applyPixiAnimation(outPixi228.skeleton, 'idle', 0);

    for (const wpnRegion of ['00z_7', 'dun']) {
      const outTex = extractRegionFromAtlasDoc(bundle228.parsedAtlas, bundle228.pagesPma, wpnRegion);
      const diff = compareRegionPixels(orig228.originals.get(wpnRegion), outTex);
      assert.ok(diff.changedRatio > 0.15, `228 庞德 ${wpnRegion} texture must be redrawn`);
    }

    // Check reshaped `RegionAttachment` dimensions & grip-bone coupling across all animations in Pixi Spine 3.8!
    let reshapedBladeChecked = false;
    let reshapedShieldChecked = false;
    for (let sIdx = 0; sIdx < outPixi228.skeleton.slots.length; sIdx += 1) {
      const origAtt = origPixi228.skeleton.slots[sIdx].getAttachment();
      const outAtt = outPixi228.skeleton.slots[sIdx].getAttachment();
      if (!origAtt || !outAtt) continue;
      const rName = outAtt.path || outAtt.name;
      if (rName === '00z_7') {
        assert.ok(outAtt instanceof spine.RegionAttachment);
        assert.ok(
          Math.max(outAtt.width, outAtt.height) > Math.max(origAtt.width, origAtt.height) * 1.15,
          `00z_7 RegionAttachment reshaped in Pixi Spine (${outAtt.width.toFixed(1)}x${outAtt.height.toFixed(1)} vs ${origAtt.width.toFixed(1)}x${origAtt.height.toFixed(1)})`,
        );
        reshapedBladeChecked = true;
      } else if (rName === 'dun') {
        assert.ok(outAtt instanceof spine.RegionAttachment);
        assert.ok(
          Math.max(outAtt.width, outAtt.height) > Math.max(origAtt.width, origAtt.height) * 1.15,
          `dun RegionAttachment reshaped in Pixi Spine (${outAtt.width.toFixed(1)}x${outAtt.height.toFixed(1)} vs ${origAtt.width.toFixed(1)}x${origAtt.height.toFixed(1)})`,
        );
        reshapedShieldChecked = true;
      }
    }
    assert.ok(reshapedBladeChecked && reshapedShieldChecked, 'Both 00z_7 and dun must mount reshaped RegionAttachments in Pixi Spine 3.8');

    for (const anim of outPixi228.skeletonData.animations) {
      for (const frac of [0, 0.5, 1]) {
        applyPixiAnimation(outPixi228.skeleton, anim.name, anim.duration * frac);
        for (const slot of outPixi228.skeleton.slots) {
          const att = slot.getAttachment();
          if (!att) continue;
          const rName = att.path || att.name;
          if (rName !== '00z_7' && rName !== 'dun') continue;
          const quad = regionWorldCornersPixi(slot.bone.matrix, att);
          const dist = pointInsideOrNearQuad([slot.bone.worldX, slot.bone.worldY], quad);
          assert.ok(dist <= 18, `228 庞德 ${anim.name} ${slot.data.name} (${rName}) grip coupling broken (dist=${dist.toFixed(2)})`);
        }
      }
    }
    assert.equal(view228.qaReport?.ok, true, '228 庞德 QA Gate must pass');

    console.log(
      `  [211 / Summon / 228 E2E] 211 poses=${poses211.length} dualFalcons=OK; Summon idleHorse=0 chargeHorse=${chargeHorseActive.length}; 228 auto_theme multiWeapons=${plannedWpnRegions.join('+')} reshaped=125%`,
    );
  },

  async adversarialRegressionsRepeatLrShareHideCustomRefAndExportQa() {
    // =========================================================================
    // 4A. `repeatFromDesign` (`再来一次`): all 6 v2.3 config fields survive!
    // =========================================================================
    const tpl502 = customTemplates.find((t) => t.templateId === 'custom-c512e00e16e6');
    const dna502 = resolveTemplateDnaForPlan(tpl502);
    const phantomId = dna502.companions[0].assetId;
    const explicitUserConfig = {
      partMode: 'free',
      withDesign: true,
      hasWeaponReference: false,
      weaponPolicy: 'auto_theme',
      companionPolicies: { [phantomId]: 'harmonize' },
      sharedLRPolicy: 'force_symmetric_reuse',
      harmonizeEffects: false,
      autoBudgetCap: 9,
    };
    let srcRun = await runner.prepareReskinRun({
      template: tpl502,
      reference: makeThemedCharacterBlob([210, 66, 88], [244, 198, 52]),
      userPrompt: '绯金魔尊，用于测试再来一次保留全部v2.3策略',
      choice: null,
      fake: true,
      design: true,
      partMode: 'free',
      weaponPolicy: 'auto_theme',
      companionPolicies: { [phantomId]: 'harmonize' },
      sharedLRPolicy: 'force_symmetric_reuse',
      harmonizeEffects: false,
      autoBudgetCap: 9,
      userConfig: explicitUserConfig,
    });
    srcRun = await runner.generateDesign(srcRun.runId, null, () => undefined);
    const repeatedRun = await runner.repeatFromDesign(srcRun.runId);
    assert.notEqual(repeatedRun.runId, srcRun.runId);
    assert.equal(repeatedRun.checkpoint, 'design');
    assert.equal(repeatedRun.weaponPolicy, 'auto_theme', 'repeatFromDesign preserves weaponPolicy');
    assert.deepEqual(repeatedRun.companionPolicies, { [phantomId]: 'harmonize' }, 'repeatFromDesign preserves companionPolicies');
    assert.equal(repeatedRun.sharedLRPolicy, 'force_symmetric_reuse', 'repeatFromDesign preserves sharedLRPolicy');
    assert.equal(repeatedRun.harmonizeEffects, false, 'repeatFromDesign preserves harmonizeEffects');
    assert.equal(repeatedRun.autoBudgetCap, 9, 'repeatFromDesign preserves autoBudgetCap');
    assert.ok(repeatedRun.userConfig, 'repeatFromDesign preserves userConfig');
    assert.equal(repeatedRun.userConfig.weaponPolicy, 'auto_theme');
    assert.deepEqual(repeatedRun.userConfig.companionPolicies, { [phantomId]: 'harmonize' });
    assert.equal(repeatedRun.userConfig.sharedLRPolicy, 'force_symmetric_reuse');
    assert.equal(repeatedRun.userConfig.harmonizeEffects, false);
    assert.equal(repeatedRun.userConfig.autoBudgetCap, 9);

    // =========================================================================
    // 4B. Real Dual-Mounted `LRshare` (`程远志` `custom-1b68af3659fc`) in `'free'` mode (0 extra flags!):
    //     `zjiao_L` / `zjiao_R` split without padding squish AND appear in Step 4 `view.parts`!
    // =========================================================================
    const tplCyz = customTemplates.find((t) => t.templateId === 'custom-1b68af3659fc');
    assert.ok(tplCyz, '程远志 (custom-1b68af3659fc) must exist');
    const origCyz = loadOriginalTemplateBundle(tplCyz);
    const origZjiao = origCyz.originals.get('zjiao');
    assert.ok(origZjiao, '程远志 original zjiao must exist');

    let recCyz = await runner.prepareReskinRun({
      template: tplCyz,
      reference: makeThemedCharacterBlob([226, 168, 44], [52, 134, 218]),
      userPrompt: '金甲渠帅，左脚赤金重靴，右脚苍蓝铁靴',
      choice: null,
      fake: true,
      design: true,
      partMode: 'free',
    });
    recCyz = await runner.generateDesign(recCyz.runId, null, () => undefined);
    recCyz = await runner.acceptDesign(recCyz.runId);
    recCyz = await runner.drawPose(recCyz.runId, '', null, () => undefined);
    recCyz = await runner.acceptPose(recCyz.runId);

    const cyzSheets = recCyz.requests.filter((r) => r.kind === 'sheet');
    const cyzPlannedSlots = cyzSheets.flatMap((r) => r.plan.slots.map((s) => s.regionName));
    assert.ok(
      cyzPlannedSlots.includes('zjiao__LR_L') && cyzPlannedSlots.includes('zjiao__LR_R'),
      `程远志 default free sheets must split zjiao__LR_L & zjiao__LR_R (got ${cyzPlannedSlots.join(', ')})`,
    );
    const cyzFreeParts = Object.assign({}, ...cyzSheets.map((r) => r.freeParts ?? {}));
    const freeBoxL = cyzFreeParts['zjiao__LR_L'];
    const freeBoxR = cyzFreeParts['zjiao__LR_R'];
    assert.ok(freeBoxL && freeBoxR, 'zjiao__LR_L and zjiao__LR_R must receive padded freeParts boxes');
    assert.ok(
      freeBoxL.width > origZjiao.width && freeBoxL.height > origZjiao.height,
      `zjiao__LR_L freeParts box (${freeBoxL.width}x${freeBoxL.height}) must be padded larger than original (${origZjiao.width}x${origZjiao.height})`,
    );

    recCyz = await runner.generateReskinRun(recCyz.runId, null, () => undefined);
    assert.equal(recCyz.checkpoint, 'generated');
    assert.equal(recCyz.errorCode, null);

    const viewCyz = await runner.loadReskinRunView(recCyz.runId);
    const viewCyzPartNames = new Set(viewCyz.parts.map((p) => p.regionName));
    assert.ok(
      viewCyzPartNames.has('zjiao__LR_L') && viewCyzPartNames.has('zjiao__LR_R'),
      `Step 4 view.parts on 程远志 must expose zjiao__LR_L and zjiao__LR_R (got ${[...viewCyzPartNames].join(', ')})`,
    );

    const zipCyz = unzipSync(await blobBytes(await runner.exportReskinRunZip(recCyz.runId)));
    const bundleCyz = decodeRuntimeFromZip(zipCyz, tplCyz);
    assert.equal(bundleCyz.manifest?.differentialQa?.pixiCrossChecked, true);

    const cyzScale = recCyz.outputScale ?? 2;
    const atlasRegionsCyz = bundleCyz.parsedAtlas.pages.flatMap((p) => p.regions);
    const zjiaoLReg = atlasRegionsCyz.find((r) => r.name === 'zjiao_L');
    const zjiaoRReg = atlasRegionsCyz.find((r) => r.name === 'zjiao_R');
    assert.ok(zjiaoLReg && zjiaoRReg, 'Compiled 程远志 atlas must contain zjiao_L and zjiao_R');
    assert.ok(
      zjiaoLReg.packedWidth > origZjiao.width * cyzScale && zjiaoLReg.packedHeight > origZjiao.height * cyzScale,
      `zjiao_L (${zjiaoLReg.packedWidth}x${zjiaoLReg.packedHeight}) must be widened without squishing padded box into ${origZjiao.width * cyzScale}x${origZjiao.height * cyzScale}`,
    );
    assert.ok(
      zjiaoRReg.packedWidth > origZjiao.width * cyzScale && zjiaoRReg.packedHeight > origZjiao.height * cyzScale,
      `zjiao_R (${zjiaoRReg.packedWidth}x${zjiaoRReg.packedHeight}) must be widened without squishing padded box into ${origZjiao.width * cyzScale}x${origZjiao.height * cyzScale}`,
    );

    const pixiCyz = buildPixiRuntime(bundleCyz.skelBytes, bundleCyz.atlasText, bundleCyz.pagesPma);
    const mountedZjiaoPaths = new Set();
    for (const anim of pixiCyz.skeletonData.animations) {
      for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
        applyPixiAnimation(pixiCyz.skeleton, anim.name, anim.duration * frac);
        for (const s of pixiCyz.skeleton.slots) {
          const p = s.getAttachment()?.path || s.getAttachment()?.name || null;
          if (p === 'zjiao_L' || p === 'zjiao_R') mountedZjiaoPaths.add(p);
        }
      }
    }
    assert.ok(
      mountedZjiaoPaths.has('zjiao_L') && mountedZjiaoPaths.has('zjiao_R'),
      `Pixi Spine 3.8 animations on 程远志 must mount both zjiao_L and zjiao_R (got ${[...mountedZjiaoPaths].join(', ')})`,
    );

    // =========================================================================
    // 4C. `502-tx` (`custom-a915980432d6`) `companionPolicies: 'hide'`:
    //     `0` active phantom or phantom-flame slots across ALL Pixi Spine animations!
    // =========================================================================
    const tpl502Tx = customTemplates.find((t) => t.templateId === 'custom-a915980432d6');
    const dna502Tx = resolveTemplateDnaForPlan(tpl502Tx);
    const phantomTxComp = dna502Tx.companions[0];
    assert.ok(phantomTxComp, '502-tx must have phantom_avatar companion');

    let recTxHide = await runner.prepareReskinRun({
      template: tpl502Tx,
      reference: makeThemedCharacterBlob([238, 188, 42], [44, 198, 224]),
      userPrompt: '无背后法相的纯金甲神将',
      choice: null,
      fake: true,
      design: true,
      partMode: 'free',
      companionPolicies: { [phantomTxComp.assetId]: 'hide' },
    });
    recTxHide = await runner.generateDesign(recTxHide.runId, null, () => undefined);
    recTxHide = await runner.acceptDesign(recTxHide.runId);
    recTxHide = await runner.drawPose(recTxHide.runId, '', null, () => undefined);
    assert.equal(
      recTxHide.requests.filter((r) => r.kind === 'pose').length,
      1,
      '502-tx with companionPolicies=hide must draw strictly 1 protagonist pose (0 companion-pose)',
    );
    recTxHide = await runner.acceptPose(recTxHide.runId);
    assert.equal(
      recTxHide.requests.filter((r) => r.trackRole === 'phantom-completion' || r.trackRole === 'companion-sheet').length,
      0,
      '502-tx with companionPolicies=hide must emit 0 phantom/companion sheets',
    );
    recTxHide = await runner.generateReskinRun(recTxHide.runId, null, () => undefined);
    const zipTxHide = unzipSync(await blobBytes(await runner.exportReskinRunZip(recTxHide.runId)));
    const bundleTxHide = decodeRuntimeFromZip(zipTxHide, tpl502Tx);
    const pixiTxHide = buildPixiRuntime(bundleTxHide.skelBytes, bundleTxHide.atlasText, bundleTxHide.pagesPma);
    const phantomSubtreeBones = collectBoneSubtreeSet(pixiTxHide.skeletonData, phantomTxComp.subtreeRootBone);
    assert.ok(phantomSubtreeBones.size >= 20, `502-tx phantom subtree under bone ${phantomTxComp.subtreeRootBone} must span >=20 bones`);

    let leakedPhantomFrames = 0;
    const leakedSlotNames = new Set();
    for (const anim of pixiTxHide.skeletonData.animations) {
      for (let step = 0; step <= 16; step += 1) {
        const t = (anim.duration * step) / 16;
        applyPixiAnimation(pixiTxHide.skeleton, anim.name, t);
        for (const slot of pixiTxHide.skeleton.slots) {
          if (!phantomSubtreeBones.has(slot.bone.data.index)) continue;
          if (slot.getAttachment() !== null && slot.color.a > 0.001) {
            leakedPhantomFrames += 1;
            leakedSlotNames.add(`${slot.data.index}:${slot.data.name}`);
          }
        }
      }
    }
    assert.equal(
      leakedPhantomFrames,
      0,
      `502-tx companionPolicies='hide' must leave 0 active phantom or phantom-flame slots across all animations, leaked: ${[...leakedSlotNames].join(', ')}`,
    );

    // =========================================================================
    // 4D. `234 孟获` (`custom-11f0f4dec4ca`) `'template'` mode + `weaponReference` (`custom_ref`):
    //     `wq` and `wq2` repainted (`changedRatio > 0.3`) while preserving `100%` `SkelMesh` & `deform`!
    // =========================================================================
    const tpl234 = customTemplates.find((t) => t.templateId === 'custom-11f0f4dec4ca');
    assert.ok(tpl234, '234 孟获 (custom-11f0f4dec4ca) must exist');
    const orig234 = loadOriginalTemplateBundle(tpl234);
    const emeraldWeaponBlob = makeThemedCharacterBlob([28, 224, 152], [248, 206, 48]);

    let rec234 = await runner.prepareReskinRun({
      template: tpl234,
      reference: makeThemedCharacterBlob([36, 198, 146], [242, 188, 44]),
      weaponReference: emeraldWeaponBlob,
      userPrompt: '翠金蛮王，手持翡翠盘龙巨刃',
      choice: null,
      fake: true,
      design: false,
      partMode: 'template',
      weaponPolicy: 'custom_ref',
    });
    assert.equal(rec234.hasWeaponReference, true, '234 孟获 template-mode custom_ref must preserve hasWeaponReference=true');
    const planned234Slots = rec234.requests
      .filter((r) => r.kind === 'sheet')
      .flatMap((r) => r.plan.slots.map((s) => s.regionName));
    assert.ok(
      planned234Slots.includes('wq') && planned234Slots.includes('wq2'),
      `234 孟获 template-mode custom_ref must keep state_swap wq and wq2 on sheets (got ${planned234Slots.join(', ')})`,
    );

    rec234 = await runner.generateReskinRun(rec234.runId, null, () => undefined);
    assert.equal(rec234.checkpoint, 'generated');
    assert.equal(rec234.errorCode, null);

    const zip234 = unzipSync(await blobBytes(await runner.exportReskinRunZip(rec234.runId)));
    const bundle234 = decodeRuntimeFromZip(zip234, tpl234);
    assert.equal(bundle234.manifest?.differentialQa?.pixiCrossChecked, true);

    for (const wpnReg of ['wq', 'wq2']) {
      const outTex = extractRegionFromAtlasDoc(bundle234.parsedAtlas, bundle234.pagesPma, wpnReg);
      const diff = compareRegionPixels(orig234.originals.get(wpnReg), outTex);
      assert.ok(
        diff.changedRatio > 0.3,
        `234 孟获 ${wpnReg} in template-mode custom_ref must be repainted (changedRatio=${diff.changedRatio.toFixed(3)} > 0.3)`,
      );
    }

    const origDoc234 = readSkel(orig234.skelBytes);
    const outDoc234 = readSkel(bundle234.skelBytes);
    for (const slotIdx of [3, 4]) {
      const origSlot = origDoc234.skins[0].slots.find((g) => g.slot === slotIdx);
      const outSlot = outDoc234.skins[0].slots.find((g) => g.slot === slotIdx);
      for (const wpnReg of ['wq', 'wq2']) {
        const origAtt = origSlot?.entries.find((e) => refString(origDoc234, e.key) === wpnReg)?.attachment;
        const outAtt = outSlot?.entries.find((e) => refString(outDoc234, e.key) === wpnReg)?.attachment;
        assert.ok(origAtt && outAtt, `234 孟获 slot ${slotIdx} ${wpnReg} attachment must exist`);
        assert.equal(outAtt.type, origAtt.type, `234 孟获 slot ${slotIdx} ${wpnReg} attachment type (${origAtt.type}) 100% preserved`);
        if (origAtt.type === 'mesh') {
          assert.deepEqual(outAtt.uvs, origAtt.uvs, `234 孟获 ${wpnReg} SkelMesh uvs 100% preserved`);
          assert.deepEqual(outAtt.triangles, origAtt.triangles, `234 孟获 ${wpnReg} SkelMesh triangles 100% preserved`);
          assert.deepEqual(outAtt.vertices, origAtt.vertices, `234 孟获 ${wpnReg} SkelMesh vertices/weights 100% preserved`);
        } else {
          assert.deepEqual(
            [outAtt.x, outAtt.y, outAtt.rotation, outAtt.scaleX, outAtt.scaleY, outAtt.width, outAtt.height],
            [origAtt.x, origAtt.y, origAtt.rotation, origAtt.scaleX, origAtt.scaleY, origAtt.width, origAtt.height],
            `234 孟获 slot ${slotIdx} ${wpnReg} SkelRegion geometry 100% preserved under enforceSharedGeometry`,
          );
        }
      }
    }
    for (const origAnim of origDoc234.animations) {
      const outAnim = outDoc234.animations.find((a) => a.name === origAnim.name);
      const origDeform3 = origAnim.deform[0]?.slots.find((s) => s.slot === 3) ?? null;
      const outDeform3 = outAnim?.deform[0]?.slots.find((s) => s.slot === 3) ?? null;
      assert.deepEqual(outDeform3, origDeform3, `234 孟获 ${origAnim.name} slot 3 deform keyframes 100% preserved`);
    }
    const origPixi234 = buildPixiRuntime(orig234.skelBytes, orig234.atlasText, orig234.pagesPma);
    const pixi234 = buildPixiRuntime(bundle234.skelBytes, bundle234.atlasText, bundle234.pagesPma);
    applyPixiAnimation(pixi234.skeleton, 'idle', 0);
    assert.ok(pixi234.skeleton.slots[3].getAttachment() instanceof spine.RegionAttachment, '234 孟获 idle@0s mounts preserved RegionAttachment wq');
    applyPixiAnimation(origPixi234.skeleton, 'attack', 0.133334);
    applyPixiAnimation(pixi234.skeleton, 'attack', 0.133334);
    const origSwapWq2 = origPixi234.skeleton.slots[3].getAttachment();
    const swapWq2 = pixi234.skeleton.slots[3].getAttachment();
    assert.ok(swapWq2 instanceof spine.MeshAttachment && swapWq2.name === 'wq2', '234 孟获 attack@0.133334s mounts preserved MeshAttachment wq2');
    const va234 = new Float32Array(origSwapWq2.worldVerticesLength);
    const vb234 = new Float32Array(swapWq2.worldVerticesLength);
    origSwapWq2.computeWorldVertices(origPixi234.skeleton.slots[3], 0, va234.length, va234, 0, 2);
    swapWq2.computeWorldVertices(pixi234.skeleton.slots[3], 0, vb234.length, vb234, 0, 2);
    for (let k = 0; k < va234.length; k += 1) {
      assert.ok(Math.abs(va234[k] - vb234[k]) <= 1e-5, `234 孟获 wq2 vertex ${k} zero drift`);
    }

    // =========================================================================
    // 4E. Exporter Differential QA Gate:
    //     Corrupted `.skel.bytes` throws `RESKIN_EXPORT_QA_CRITICAL` in BOTH single & batch export (never swallowed)!
    // =========================================================================
    let recCorrupt = await runner.prepareReskinRun({
      template: tpl234,
      reference: makeThemedCharacterBlob([188, 72, 224], [244, 198, 52]),
      userPrompt: '用于验证损坏骨骼导出阻断',
      choice: null,
      fake: true,
      design: false,
      partMode: 'template',
    });
    recCorrupt = await runner.generateReskinRun(recCorrupt.runId, null, () => undefined);
    assert.equal(recCorrupt.checkpoint, 'generated');
    // Inject corrupted `.skel.bytes` override into storage:
    memBlobs.set(`${recCorrupt.runId}:skeleton`, new Blob([new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00])]));

    await assert.rejects(
      () => runner.exportReskinRunZip(recCorrupt.runId),
      (err) => err instanceof Error && err.message === 'RESKIN_EXPORT_QA_CRITICAL',
      'exportReskinRunZip must throw RESKIN_EXPORT_QA_CRITICAL (never raw RangeError) on corrupted .skel.bytes',
    );
    await assert.rejects(
      () => runner.exportReskinBatchZip([rec234.runId, recCorrupt.runId]),
      (err) => err instanceof Error && err.message === 'RESKIN_EXPORT_QA_CRITICAL',
      'exportReskinBatchZip must RETHROW RESKIN_EXPORT_QA_CRITICAL instead of swallowing into skippedCount',
    );

    console.log(
      '  [Adversarial Suite] repeatFromDesign(6/6)=OK; 程远志 LRshare(widened+view.parts)=OK; 502-tx hide(0 leaked flames)=OK; 234 template+custom_ref(wq/wq2>0.3+100%Mesh)=OK; batchZip(RESKIN_EXPORT_QA_CRITICAL)=OK',
    );
  },

  async fourLive502FixesMultiWaveUnpaddedUvVlmRoutingAndPlasterHead() {
    const tpl502 = customTemplates.find((t) => t.templateId === 'custom-c512e00e16e6');
    const tpl502Tx = customTemplates.find((t) => t.templateId === 'custom-a915980432d6');
    assert.ok(tpl502 && tpl502Tx, '502 and 502-tx must exist');
    const orig502 = loadOriginalTemplateBundle(tpl502);
    const orig502Tx = loadOriginalTemplateBundle(tpl502Tx);
    const doc502 = readSkel(orig502.skelBytes);
    const doc502Tx = readSkel(orig502Tx.skelBytes);
    const dna502 = resolveTemplateDnaForPlan(tpl502);
    const dna502Tx = resolveTemplateDnaForPlan(tpl502Tx);
    const phantom502 = dna502.companions.find((c) => c.kind === 'phantom_avatar');
    const phantom502Tx = dna502Tx.companions.find((c) => c.kind === 'phantom_avatar');
    assert.ok(phantom502 && phantom502Tx);

    // =========================================================================
    // 5A. Bug 4: Faceless Plaster Head Dome + Earring Erasure on `502` & `502-tx` + Zero Foot/Shoe Prompt Leak
    // =========================================================================
    const forbiddenFootWordingRe = /双脚鞋尖|双脚落位|鞋靴/u;
    for (const [label, tpl, orig, doc, comp] of [
      ['502', tpl502, orig502, doc502, phantom502],
      ['502-tx', tpl502Tx, orig502Tx, doc502Tx, phantom502Tx],
    ]) {
      const vpSetup = computeCompanionCanonicalViewport(tpl, doc, comp, orig.originals, 1024);
      const headPlan = detectPhantomHeadMaskPlan(
        doc,
        vpSetup.pose,
        comp,
        vpSetup.isolation.visibleSlotIndices,
        vpSetup.viewport,
      );
      assert.ok(headPlan, `[${label}] detectPhantomHeadMaskPlan must detect phantom head & earrings`);
      assert.equal(headPlan.headBone, 84, `[${label}] anatomical headBone must be 84 (bone199)`);
      assert.ok(headPlan.headSlotIndices.length >= 1, `[${label}] must detect kl_3 head slot`);
      assert.equal(headPlan.earringSlotIndices.length, 2, `[${label}] must detect BOTH side jagged hook earrings (kl_33 & kl_34)`);

      const [aiGuideBlob, rawTplGuideBlob] = await Promise.all([
        companionAiPoseGuideOf(`bug4-check-${tpl.templateId}`, tpl, comp),
        companionTemplateGuideOf(`bug4-check-${tpl.templateId}`, tpl, comp),
      ]);
      const aiGuideImg = await decodeStraightBlob(aiGuideBlob);
      const rawTplGuideImg = await decodeStraightBlob(rawTplGuideBlob);
      const aiBounds = foregroundBoundsOf(aiGuideImg);
      assert.ok(aiBounds.count > 100000, `[${label}] phantom AI guide must preserve spread arms, hands, torso, and lower flame strips`);
      assert.ok(aiBounds.meanChroma < 0.03, `[${label}] phantom AI guide must be desaturated cool plaster gray (meanChroma=${aiBounds.meanChroma.toFixed(4)})`);

      // Verify head interior & earring boxes changed decisively vs unmasked raw guide (erasing face & jagged earrings)
      const checkBoxErased = (box, tag) => {
        const x0 = Math.max(0, Math.floor(box.minX));
        const x1 = Math.min(aiGuideImg.width - 1, Math.ceil(box.maxX));
        const y0 = Math.max(0, Math.floor(box.minY));
        const y1 = Math.min(aiGuideImg.height - 1, Math.ceil(box.maxY));
        let changed = 0;
        let total = 0;
        for (let y = y0; y <= y1; y += 1) {
          for (let x = x0; x <= x1; x += 1) {
            const at = (y * aiGuideImg.width + x) * 4;
            const rawLuma = 0.299 * rawTplGuideImg.rgba[at] + 0.587 * rawTplGuideImg.rgba[at + 1] + 0.114 * rawTplGuideImg.rgba[at + 2];
            const aiLuma = 0.299 * aiGuideImg.rgba[at] + 0.587 * aiGuideImg.rgba[at + 1] + 0.114 * aiGuideImg.rgba[at + 2];
            if (rawTplGuideImg.rgba[at + 3] < 24 && Math.abs(aiLuma - 241) < 6) continue;
            total += 1;
            if (Math.abs(aiLuma - rawLuma) > 18 || rawTplGuideImg.rgba[at + 3] < 24) changed += 1;
          }
        }
        assert.ok(total > 50 && changed / total > 0.35, `[${label}] ${tag} must be erased/replaced by faceless plaster dome (changed=${changed}/${total})`);
      };
      checkBoxErased(headPlan.headBox, 'phantom face/headBox');
      headPlan.earringBoxes.forEach((eb, i) => checkBoxErased(eb, `earringBox[${i}]`));
    }

    const composerPrev502 = buildComposerPromptPreviews({
      template: tpl502,
      userPrompt: '幽紫苍炎神将，背后魔神魂体法相',
      partMode: 'free',
      withDesign: true,
      autoAdvance: true,
      hasWeaponReference: false,
    });
    const compPosePreview = composerPrev502.items.find((i) => i.trackRole === 'companion-pose');
    assert.ok(compPosePreview, '502 composer preview must include companion-pose');
    assert.equal(
      forbiddenFootWordingRe.test(compPosePreview.finalPrompt),
      false,
      `companion-pose finalPrompt must have ZERO humanoid foot/shoe wording: ${compPosePreview.finalPrompt}`,
    );
    assert.ok(/无五官雕塑假人头几何体/u.test(compPosePreview.finalPrompt));

    // =========================================================================
    // 5B, 5C, 5D. Bug 1 (Multi-Wave Re-Layout) + Bug 2 (1:1 Unpadded 1x & 2x UV) + Bug 3 (VLM Review Image Routing)
    // =========================================================================
    const comp1024Setup = computeCompanionCanonicalViewport(tpl502, doc502, phantom502, orig502.originals, 1024);
    const vp1024 = comp1024Setup.viewport;
    const refSample = comp1024Setup.isolation.referenceFrame.sampleTime;

    const capabilities = {
      maxReferenceCount: 6,
      supportedSizes: ['1024x1024', '1536x1024', '1024x1536', '2048x2048'],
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
    const hostRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsk-v23-four-fixes-'));
    const shaHex = (bytes) => `sha256-${crypto.createHash('sha256').update(bytes).digest('hex')}`;
    const charBlob = makeThemedCharacterBlob([88, 132, 242], [238, 184, 46]);
    let waveNumber = 1;

    // Helper: paints deterministic 1:1 `layInto(orig, freeBox)` solid-color silhouettes into a `phantom-completion` sheet
    // so we can assert ZERO `fitWeaponInto` margin shrinkage at both 1x and 2x `SHARP_SCALE`!
    function paintExactUnpaddedPhantomCompletionSheet(matchReq, rgb, outScale = 1) {
      const plan = matchReq.plan;
      const bgRgb = parseHexColor(plan.backgroundColor || '#22cc44');
      const canvas = createImage(plan.width * outScale, plan.height * outScale, [...bgRgb, 255]);
      for (const slot of plan.slots) {
        const orig = orig502.originals.get(slot.regionName);
        if (!orig) continue;
        const freeBox = matchReq.freeParts?.[slot.regionName];
        const placed1x = freeBox ? layInto(orig, freeBox) : orig;
        // Recolor every non-transparent pixel of `placed1x` to `rgb` while keeping its exact 1:1 silhouette inside `freeBox`
        const colored = createImage(placed1x.width, placed1x.height, [0, 0, 0, 0]);
        for (let i = 0; i < placed1x.rgba.length; i += 4) {
          const a = placed1x.rgba[i + 3];
          if (a < 24) continue;
          colored.rgba[i] = rgb[0];
          colored.rgba[i + 1] = rgb[1];
          colored.rgba[i + 2] = rgb[2];
          colored.rgba[i + 3] = 255;
        }
        const fittedSlot = resizeRgba(colored, slot.width * outScale, slot.height * outScale);
        for (let sy = 0; sy < fittedSlot.height; sy += 1) {
          for (let sx = 0; sx < fittedSlot.width; sx += 1) {
            const sAt = (sy * fittedSlot.width + sx) * 4;
            if (fittedSlot.rgba[sAt + 3] < 128) continue;
            const dx = slot.x * outScale + sx;
            const dy = slot.y * outScale + sy;
            if (dx < 0 || dy < 0 || dx >= canvas.width || dy >= canvas.height) continue;
            const dAt = (dy * canvas.width + dx) * 4;
            canvas.rgba[dAt] = fittedSlot.rgba[sAt];
            canvas.rgba[dAt + 1] = fittedSlot.rgba[sAt + 1];
            canvas.rgba[dAt + 2] = fittedSlot.rgba[sAt + 2];
            canvas.rgba[dAt + 3] = 255;
          }
        }
      }
      return canvas;
    }

    const host = createLocalWorkflowGenerationHost({
      root: hostRoot,
      templateRoot: hostRoot,
      validateSelection: async () => capabilities,
      executeProvider: async (_session, input) => {
        input.markProviderIssued();
        const req = input.request;
        const currentRec = [...memRuns.values()].find((r) => `reskin-${r.runId}` === req.projectId);
        const matchIdx = currentRec.requests.findIndex((r) => r.operationId === req.operationId);
        const matchReq = currentRec.requests[matchIdx];
        const charDec = decodeBrowserRgbaPng(await blobBytes(charBlob));
        const charImg = { width: charDec.width, height: charDec.height, rgba: new Uint8Array(charDec.rgba) };
        const bgHex = req.parameters.backgroundColor || '#22cc44';

        if (req.outputKind === 'reskin-design') {
          return { bytes: encodeBrowserRgbaPng(fakeDesignSheet(charImg, null, bgHex)) };
        }
        if (req.outputKind === 'reskin-pose' || req.outputKind === 'reskin-pose-master') {
          if (matchReq?.trackRole === 'companion-pose') {
            assert.equal(
              forbiddenFootWordingRe.test(req.finalPrompt),
              false,
              'Sent companion-pose finalPrompt must contain ZERO humanoid foot/shoe wording',
            );
            if (waveNumber === 1) {
              // Wave 1: 1024x1024 pose with warm-orange hue & outer unoccluded `kl_12` / `kl_13` / `yidai1` / `kl_fa9` omitted so they fall onto Wave 1's `phantom-completion` sheet!
              const omitInWave1 = new Set(['kl_12', 'kl_13', 'yidai1', 'kl_fa9']);
              const wave1Originals = new Map();
              const phantomSet = new Set(phantom502.activeRegions);
              for (const [rName, origImg] of orig502.originals) {
                if (omitInWave1.has(rName)) {
                  wave1Originals.set(rName, createImage(origImg.width, origImg.height, [0, 0, 0, 0]));
                } else if (phantomSet.has(rName)) {
                  wave1Originals.set(rName, harmonizeTextureOklab(origImg, { primary: { L: 0.74, C: 0.15, h: 55 } }));
                } else {
                  wave1Originals.set(rName, origImg);
                }
              }
              const rendered1K = renderPhantomReferencePose(doc502, wave1Originals, {
                phantomSlots: comp1024Setup.isolation.visibleSlotIndices,
                animation: refSample.animation,
                timeSeconds: refSample.effectiveTimeSeconds,
                canvasWidth: 1024,
                canvasHeight: 1024,
                viewport: vp1024,
                backgroundRgba: [...parseHexColor(bgHex), 255],
              });
              return { bytes: encodeBrowserRgbaPng(rendered1K.image) };
            }
            // Wave 2: Full 2048x2048 (2K) emerald-cyan phantom pose (hue 192°) where `kl_fa9` / `kl_32` / `kl_51` become UV-direct (`readyTextures`)!
            const wave2Originals = new Map();
            const phantomSet = new Set(phantom502.activeRegions);
            for (const [rName, origImg] of orig502.originals) {
              wave2Originals.set(
                rName,
                phantomSet.has(rName)
                  ? harmonizeTextureOklab(origImg, { primary: { L: 0.76, C: 0.155, h: 192 } })
                  : origImg,
              );
            }
            const rendered2K = renderPhantomReferencePose(doc502, wave2Originals, {
              phantomSlots: comp1024Setup.isolation.visibleSlotIndices,
              animation: refSample.animation,
              timeSeconds: refSample.effectiveTimeSeconds,
              canvasWidth: 2048,
              canvasHeight: 2048,
              viewport: {
                worldToImage: vp1024.worldToImage.map((v) => v * 2),
                canvasWidth: 2048,
                canvasHeight: 2048,
              },
              backgroundRgba: [...parseHexColor(bgHex), 255],
            });
            return { bytes: encodeBrowserRgbaPng(rendered2K.image) };
          }
          const guideBytes = input.resolveArtifact(req.references[0].artifactRef).bytes;
          const guideDec = decodeBrowserRgbaPng(new Uint8Array(guideBytes));
          const pose1K = fakePoseImage(
            { width: guideDec.width, height: guideDec.height, rgba: new Uint8Array(guideDec.rgba) },
            charImg,
            bgHex,
          );
          return { bytes: encodeBrowserRgbaPng(resizeRgba(pose1K, 2048, 2048)) };
        }
        if (req.outputKind === 'reskin-sheet-free' || req.outputKind === 'reskin-sheet') {
          if (matchReq?.trackRole === 'phantom-completion') {
            // Wave 1 paints warm-red [235, 72, 48] at 1x; Wave 2 paints 2x high-res deep-violet [172, 62, 242] exact `layInto(orig, freeBox)` markers!
            const markerRgb = waveNumber === 1 ? [235, 72, 48] : [172, 62, 242];
            const outScale = waveNumber === 1 ? 1 : 2;
            return { bytes: encodeBrowserRgbaPng(paintExactUnpaddedPhantomCompletionSheet(matchReq, markerRgb, outScale)) };
          }
          const sheetBlob = memBlobs.get(`${currentRec.runId}:sheet:${matchIdx}`);
          const sheetDec = decodeBrowserRgbaPng(await blobBytes(sheetBlob));
          const placeholders = new Set([
            ...Object.keys(matchReq?.freeParts ?? {}),
            ...(matchReq?.plan.slots ?? []).map((s) => s.regionName).filter((name) => isHead(tpl502, name)),
          ]);
          const painted = fakeRepaintFreeSheet(
            { width: sheetDec.width, height: sheetDec.height, rgba: new Uint8Array(sheetDec.rgba) },
            bgHex,
            placeholders,
            matchReq.plan,
          );
          return { bytes: encodeBrowserRgbaPng(painted) };
        }
        throw new Error(`Unexpected outputKind: ${req.outputKind}`);
      },
    });

    const dispatch = (method, pathname, body, searchParams = new URLSearchParams()) =>
      host.dispatch({ method, pathname: `/api/local-workflow-generation${pathname}`, body, searchParams, sessionHash: 'v23-four-fixes-session' });

    const hostDeps = {
      pollMs: 5,
      async prepare(input) {
        const uploadedRefs = [];
        for (const ref of input.references) {
          const bytes = await blobBytes(ref.blob);
          const up = await dispatch('POST', '/references', {
            projectId: input.projectId,
            reference: { imageId: ref.imageId, version: ref.version, sha256: ref.sha256, sourceKind: ref.sourceKind, roles: ref.roles },
            base64: Buffer.from(bytes).toString('base64'),
          });
          assert.equal(up.status, 200);
          uploadedRefs.push(up.body);
        }
        const operationId = `op-${crypto.randomUUID()}`;
        return {
          schemaVersion: 'workflow-generation-1',
          operationId,
          projectId: input.projectId,
          outputKind: input.outputKind,
          intent: 'new',
          userPrompt: input.userPrompt,
          correctionPrompt: '',
          ...(input.customFinalPrompt ? { customFinalPrompt: input.customFinalPrompt } : {}),
          ...(input.reskinStylePrompt ? { reskinStylePrompt: input.reskinStylePrompt } : {}),
          finalPrompt: compileWorkflowPrompt({
            outputKind: input.outputKind,
            references: uploadedRefs,
            userPrompt: input.userPrompt,
            correctionPrompt: '',
            ...(input.customFinalPrompt ? { customFinalPrompt: input.customFinalPrompt } : {}),
            ...(input.reskinStylePrompt ? { reskinStylePrompt: input.reskinStylePrompt } : {}),
            richness: 'standard',
            handheldScope: 'include',
            parameters: input.parameters,
            ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
          }),
          styleLockPrompt: STYLE_LOCK_PROMPT,
          styleLockVersion: 'short-style-4.8.1',
          styleLockHash: shaHex(Buffer.from(STYLE_LOCK_PROMPT)),
          styleLockSent: false,
          splitRuleId: null,
          richness: 'standard',
          handheldScope: 'include',
          ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
          ruleHash: shaHex(Buffer.from('reskin')),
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
        assert.equal(res.status, 200, `Host rejected ${frozen.outputKind}: ${JSON.stringify(res.body)}`);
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
          const dl = await dispatch('GET', `/requests/${receipt.generationId}/outputs/${out.outputIndex}`, undefined, new URLSearchParams({ projectId: receipt.projectId }));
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

    function computeAlphaIoU(imgA, imgB) {
      const alignedB = (imgA.width === imgB.width && imgA.height === imgB.height)
        ? imgB
        : resizeRgba(imgB, imgA.width, imgA.height);
      let inter = 0;
      let union = 0;
      for (let i = 3; i < imgA.rgba.length; i += 4) {
        const aOn = imgA.rgba[i] >= 24;
        const bOn = alignedB.rgba[i] >= 24;
        if (aOn && bOn) inter += 1;
        if (aOn || bOn) union += 1;
      }
      return union > 0 ? inter / union : 0;
    }

    try {
      // ---- Wave 1 ----
      let rec = await runner.prepareReskinRun({
        template: tpl502,
        reference: charBlob,
        userPrompt: '苍蓝金甲神将，背后守护法相',
        choice: modelChoice,
        fake: false,
        design: true,
        partMode: 'free',
      });
      rec = await runner.generateDesign(rec.runId, modelChoice, () => undefined, hostDeps);
      rec = await runner.acceptDesign(rec.runId);
      rec = await runner.drawPose(rec.runId, '', modelChoice, () => undefined, hostDeps);
      rec = await runner.acceptPose(rec.runId);

      const wave1CompIdx = rec.requests.findIndex((r) => r.kind === 'sheet' && r.trackRole === 'phantom-completion');
      assert.ok(wave1CompIdx >= 0, 'Wave 1 must plan a phantom-completion sheet');
      const wave1CompSlots = rec.requests[wave1CompIdx].plan.slots.map((s) => s.regionName);
      for (const omittedInWave1 of ['kl_12', 'kl_13']) {
        assert.ok(wave1CompSlots.includes(omittedInWave1), `Wave 1 phantom-completion must include ${omittedInWave1} (got ${wave1CompSlots.join(',')})`);
      }

      rec = await runner.generateReskinRun(rec.runId, modelChoice, () => undefined, hostDeps);
      assert.equal(rec.checkpoint, 'generated');
      for (const rName of wave1CompSlots) {
        assert.equal(rec.picks[rName], wave1CompIdx, `Wave 1 record.picks[${rName}] points to Wave 1 sheet ${wave1CompIdx}`);
      }
      // Warm decoded caches by loading Wave 1 view
      const wave1View = await runner.loadReskinRunView(rec.runId);
      const wave1Runtime = await decodeRuntimeFromView(wave1View, tpl502, orig502);

      // ---- Return to Step 2 & Reroll Track 2 Phantom Pose (Wave 2) ----
      waveNumber = 2;
      rec = await runner.setReskinCheckpoint(rec.runId, 'pose');
      assert.equal(rec.checkpoint, 'pose');
      rec = await runner.drawPose(
        rec.runId,
        '重抽成青蓝灵焰魔神魂体',
        modelChoice,
        () => undefined,
        hostDeps,
        null,
        null,
        null,
        phantom502.assetId,
      );

      // ---- Bug 3 Check (Step 2 `poseReviewImages`) ----
      const poseViewWave2 = await runner.loadReskinRunView(rec.runId);
      const protagTrk = poseViewWave2.poseTracks[0];
      const phantomTrk = poseViewWave2.poseTracks[1];
      assert.ok(protagTrk.poseImage && phantomTrk.poseImage && protagTrk.poseImage !== phantomTrk.poseImage);
      assert.ok(protagTrk.poseAiGuide && phantomTrk.poseAiGuide && protagTrk.poseAiGuide !== phantomTrk.poseAiGuide);

      const step2CompPreview = buildPoseStepPromptPreview({
        record: rec,
        template: tpl502,
        note: '调整法相双翼灵火',
        hasExtraReference: false,
        isRedraw: true,
        basePoseIndex: rec.companionPoses[phantom502.assetId],
        trackEntityId: phantom502.assetId,
        companion: { assetId: phantom502.assetId, kind: phantom502.kind, label: phantom502.label },
      });
      assert.equal(forbiddenFootWordingRe.test(step2CompPreview.finalPrompt), false);
      const step2ReviewImages = buildPoseReviewImages({
        poseTracks: poseViewWave2.poseTracks,
        redrawModeBySlot: { pose: 'edit', [`pose:companion:${phantom502.assetId}`]: 'edit' },
        designSheet: poseViewWave2.designSheet,
        characterReference: charBlob,
      });
      const resolvedStep2Comp = resolveEntryReviewBlobs(step2CompPreview, step2ReviewImages);
      assert.equal(
        resolvedStep2Comp.attached.some((a) => a.blob === phantomTrk.poseAiGuide),
        true,
        'Step 2 companion-pose VLM review must resolve phantom poseAiGuide',
      );
      assert.equal(
        resolvedStep2Comp.attached.some((a) => a.blob === phantomTrk.poseImage),
        true,
        'Step 2 companion-pose VLM review must resolve phantom poseImage',
      );
      assert.equal(
        resolvedStep2Comp.attached.some((a) => a.blob === protagTrk.poseAiGuide || a.blob === protagTrk.poseImage),
        false,
        'Step 2 companion-pose VLM review must NEVER attach protagonist poseAiGuide or protagonist poseImage',
      );

      // ---- `acceptPose` -> Wave 2 Re-Layout ----
      rec = await runner.acceptPose(rec.runId);
      assert.equal(rec.checkpoint, 'sheets');

      const latestWaveGroup = Math.max(...rec.requests.filter((r) => r.kind === 'sheet').map((r) => r.group));
      const wave2CompIdx = rec.requests.findIndex(
        (r) => r.kind === 'sheet' && r.group === latestWaveGroup && r.trackRole === 'phantom-completion',
      );
      assert.ok(wave2CompIdx > wave1CompIdx, 'Wave 2 must create a new phantom-completion sheet request');
      const wave2CompSlots = rec.requests[wave2CompIdx].plan.slots.map((s) => s.regionName);

      const switchedToUvInWave2 = wave1CompSlots.filter((rName) => !wave2CompSlots.includes(rName));
      assert.ok(
        switchedToUvInWave2.includes('kl_12') && switchedToUvInWave2.includes('kl_13') && switchedToUvInWave2.length >= 3,
        `kl_12, kl_13 (and >=3 regions total) must switch from Wave 1 sheet to UV-direct in Wave 2 (switched=${switchedToUvInWave2.join(',')}, wave2CompSlots=${wave2CompSlots.join(',')})`,
      );
      for (const rName of switchedToUvInWave2) {
        assert.equal(rec.picks[rName], undefined, `Stale Wave 1 sheet pick record.picks[${rName}] must be deleted on Wave 2 acceptPose`);
        assert.equal(imageCache.has(`${rec.runId}:phantom-uv:${rName}`), false, `Stale imageCache entry for ${rName} must be evicted`);
      }

      // ---- Bug 3 Check (Step 3 `sheetsReviewImages`) ----
      const sheetsViewWave2 = await runner.loadReskinRunView(rec.runId);
      const step3Items = buildSheetsStepPromptPreviews({ record: rec, template: tpl502 });
      const step3PhantomItem = step3Items.find((i) => i.trackRole === 'phantom-completion');
      assert.ok(step3PhantomItem, 'Step 3 prompt previews must include phantom-completion item');
      const step3ReviewImages = buildSheetsReviewImages({
        record: rec,
        sheets: sheetsViewWave2.sheets,
        poseTracks: sheetsViewWave2.poseTracks,
        poseImage: sheetsViewWave2.poseImage,
        poseTemplate: sheetsViewWave2.poseTemplate,
        poseAiGuide: sheetsViewWave2.poseAiGuide,
        designSheet: sheetsViewWave2.designSheet,
        characterReference: charBlob,
      });
      const sheetsPhantomTrk = sheetsViewWave2.poseTracks.find((t) => t.entityId === phantom502.assetId);
      const resolvedStep3Phantom = resolveEntryReviewBlobs(step3PhantomItem, step3ReviewImages);
      assert.equal(
        resolvedStep3Phantom.attached.some((a) => a.blob === sheetsPhantomTrk.poseImage),
        true,
        'Step 3 phantom-completion VLM review MUST resolve phantom poseImage',
      );
      assert.equal(
        resolvedStep3Phantom.attached.some((a) => a.blob === sheetsViewWave2.poseImage),
        false,
        'Step 3 phantom-completion VLM review must NEVER resolve protagonist poseImage',
      );

      // ---- Wave 2 `generateReskinRun` ----
      rec = await runner.generateReskinRun(rec.runId, modelChoice, () => undefined, hostDeps);
      assert.equal(rec.checkpoint, 'generated');
      assert.equal(rec.outputScale, 2, 'Wave 2 compiled outputScale must be 2 (SHARP_SCALE)');

      const wave2View = await runner.loadReskinRunView(rec.runId);
      const wave2Runtime = await decodeRuntimeFromView(wave2View, tpl502, orig502);

      // ---- Bug 1 Check: Compiled Atlas & `view.parts` Contain Wave 2's New Emerald-Cyan UV Texture (NOT Wave 1 Warm-Red Sheet!) ----
      for (const rName of switchedToUvInWave2) {
        const pickedIdx = rec.picks[rName];
        assert.notEqual(pickedIdx, wave1CompIdx, `Wave 2 record.picks[${rName}] must not point to Wave 1 sheet`);
        const partEntry = wave2View.parts.find((p) => p.regionName === rName);
        assert.ok(partEntry, `Wave 2 view.parts must expose ${rName}`);
        assert.equal(partEntry.current, pickedIdx, `Wave 2 view.parts[${rName}].current must point to Wave 2 UV batch`);

        const w1Reg = extractRegionFromAtlasDoc(wave1Runtime.parsedAtlas, wave1Runtime.pagesPma, rName);
        const w2Reg = extractRegionFromAtlasDoc(wave2Runtime.parsedAtlas, wave2Runtime.pagesPma, rName);
        const thumbImg = await decodeStraightBlob(partEntry.thumb);
        const w1Hue = dominantChromaticHueOf(w1Reg);
        const w2Hue = dominantChromaticHueOf(w2Reg);
        const thumbHue = dominantChromaticHueOf(thumbImg);
        assert.ok(w1Hue !== null && w2Hue !== null && thumbHue !== null, `${rName} must have chromatic pixels in Wave 1 & Wave 2`);
        assert.ok(
          circularHueDistanceDeg(w1Hue, w2Hue) > 70,
          `${rName} compiled atlas hue must switch from Wave 1 warm-red (${w1Hue.toFixed(1)}°) to Wave 2 emerald-cyan UV (${w2Hue.toFixed(1)}°)`,
        );
        assert.ok(
          circularHueDistanceDeg(thumbHue, w2Hue) < 25,
          `${rName} view.parts.thumb hue (${thumbHue.toFixed(1)}°) must match Wave 2 UV (${w2Hue.toFixed(1)}°), zero stale partThumbBlobCache!`,
        );
      }

      // ---- Bug 3 Check (Step 4 `repaintReviewImages` & Composer `composerReviewImages`) ----
      const origFa6 = orig502.originals.get('kl_fa6');
      const step4Items = buildRepaintPromptPreviews({
        record: rec,
        template: tpl502,
        selectedRegions: ['kl_fa6'],
        partMode: 'free',
        note: '加强法相发束灵火',
        hasPartReference: false,
        templateSizes: [{ regionName: 'kl_fa6', width: origFa6.width, height: origFa6.height }],
        freeSizes: [{ regionName: 'kl_fa6', width: origFa6.width + 48, height: origFa6.height + 48 }],
      });
      const step4ReviewImages = buildRepaintReviewImages({
        items: step4Items,
        parts: wave2View.parts,
        poseTracks: wave2View.poseTracks,
        poseImage: wave2View.poseImage,
        poseTemplate: wave2View.poseTemplate,
        poseAiGuide: wave2View.poseAiGuide,
        designSheet: wave2View.designSheet,
        characterReference: charBlob,
      });
      const finalPhantomTrk = wave2View.poseTracks.find((t) => t.entityId === phantom502.assetId);
      const resolvedStep4 = resolveEntryReviewBlobs(step4Items[0], step4ReviewImages);
      assert.equal(resolvedStep4.attached.some((a) => a.blob === finalPhantomTrk.poseImage), true);
      assert.equal(resolvedStep4.attached.some((a) => a.blob === wave2View.poseImage), false);

      const uploadedProtagOwnPose = makeThemedCharacterBlob([200, 90, 90], [240, 200, 60]);
      const composerRevImages = buildComposerReviewImages({
        items: composerPrev502.items,
        characterReference: charBlob,
        ownPose: uploadedProtagOwnPose,
      });
      const resolvedComposerPhantom = resolveEntryReviewBlobs(
        composerPrev502.items.find((i) => i.trackRole === 'phantom-completion'),
        composerRevImages,
      );
      assert.equal(resolvedComposerPhantom.attached.some((a) => a.blob === uploadedProtagOwnPose), false);

      // ---- Bug 2 Check: `phantom-completion` 1:1 Unpadded Alignment at BOTH 2x (`SHARP_SCALE`) AND 1x! ----
      const assertUnpaddedPhantomCompletionAtScale = async (expectedScale) => {
        const curView = await runner.loadReskinRunView(rec.runId);
        assert.equal(curView.record.outputScale, expectedScale);
        const curBundle = await decodeRuntimeFromView(curView, tpl502, orig502);
        const compReq = curView.record.requests[wave2CompIdx];
        let iouSum = 0;
        for (const rName of wave2CompSlots) {
          const orig = orig502.originals.get(rName);
          const freeBox = compReq.freeParts?.[rName];
          assert.ok(orig && freeBox, `${rName} must have orig and padded freeBox`);
          assert.ok(
            freeBox.width > orig.width && freeBox.height > orig.height && freeBox.offsetX < 0 && freeBox.offsetY < 0,
            `${rName} freeBox (${freeBox.width}x${freeBox.height} @ ${freeBox.offsetX},${freeBox.offsetY}) must be genuinely padded around orig (${orig.width}x${orig.height})`,
          );
          const outReg = extractRegionFromAtlasDoc(curBundle.parsedAtlas, curBundle.pagesPma, rName);
          assert.equal(outReg.width, orig.width * expectedScale, `[${expectedScale}x] ${rName} width must match origW * ${expectedScale}`);
          assert.equal(outReg.height, orig.height * expectedScale, `[${expectedScale}x] ${rName} height must match origH * ${expectedScale}`);

          const rawCutBlob = memBlobs.get(`${rec.runId}:version:${wave2CompIdx}:${rName}`);
          const rawCut = await decodeStraightBlob(rawCutBlob);
          const oldShrunk = fitWeaponInto(rawCut, orig.width * expectedScale, orig.height * expectedScale);

          const iouUnpadded = computeAlphaIoU(outReg, orig);
          const iouShrunk = computeAlphaIoU(oldShrunk, orig);
          iouSum += iouUnpadded;
          assert.ok(
            iouUnpadded >= 0.88,
            `[${expectedScale}x] ${rName} unpadded 1:1 UV IoU must be >= 0.88 (0 margin shrinkage), got ${iouUnpadded.toFixed(4)}`,
          );
          assert.ok(
            iouUnpadded > iouShrunk + 0.30,
            `[${expectedScale}x] ${rName} unpadded IoU (${iouUnpadded.toFixed(3)}) must beat fitWeaponInto shrunken IoU (${iouShrunk.toFixed(3)}) by > 0.30`,
          );
        }
        const meanIou = iouSum / wave2CompSlots.length;
        assert.ok(
          meanIou >= 0.94,
          `[${expectedScale}x] mean unpadded 1:1 UV IoU across all ${wave2CompSlots.length} completion slots must be >= 0.94 (got ${meanIou.toFixed(4)})`,
        );
      };

      await assertUnpaddedPhantomCompletionAtScale(2);
      await runner.setReskinSharp(rec.runId, false);
      await assertUnpaddedPhantomCompletionAtScale(1);
      await runner.setReskinSharp(rec.runId, true);

      console.log(
        `  [Four Live 502 Fixes] Bug4(502+502tx headBone=84+2earrings+0footWords)=OK; Bug1(Wave1->Wave2 UV switch=${switchedToUvInWave2.join('+')})=OK; Bug2(1x&2x 1:1 IoU>=0.94)=OK; Bug3(VLM review routing)=OK`,
      );
    } finally {
      fs.rmSync(hostRoot, { recursive: true, force: true });
    }
  },

  async uploadedCompanionReferenceRoutesThroughRunnerHostAndRepeatFromDesign() {
    const tpl505 = distTemplates.find((t) => t.templateId === '505魔神马超');
    const tpl502 = customTemplates.find((t) => t.templateId === 'custom-c512e00e16e6');
    assert.ok(tpl505 && tpl502, '505魔神马超 and 502 魔神司马懿 must exist');
    const mount505 = resolveTemplateDnaForPlan(tpl505)?.companions.find((c) => c.kind === 'mount');
    const phantom502 = resolveTemplateDnaForPlan(tpl502)?.companions.find((c) => c.kind === 'phantom_avatar');
    assert.ok(mount505 && phantom502, 'mount505 and phantom502 companions must exist');

    const capabilities = {
      maxReferenceCount: 4,
      supportedSizes: ['1024x1024', '1536x1024', '1024x1536'],
      supportsAlpha: true,
      maxBatchCount: 1,
    };
    const modelChoice = {
      providerId: 'p-comp',
      providerProfileId: 'pp-comp',
      localModelId: 'm-comp',
      remoteModelId: 'gemini-nano-banana-3',
      providerConfigRevision: 'r-comp',
      manifestRevision: 'mr-comp',
      operationProfileId: 'op-comp',
      bindingId: 'b-comp',
      requestCodecId: 'rc-comp',
      resultCodecId: 'rr-comp',
    };
    const shaHex = (buf) => `sha256-${crypto.createHash('sha256').update(buf).digest('hex')}`;

    const hostRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsk-comp-ref-'));
    const captured = [];
    const charBlob = makeThemedCharacterBlob([232, 86, 52], [246, 206, 62]);
    const compRefBlob = makeThemedCharacterBlob([36, 114, 242], [186, 232, 255]);
    const charDec = decodeBrowserRgbaPng(await blobBytes(charBlob));
    const charImg = { width: charDec.width, height: charDec.height, rgba: new Uint8Array(charDec.rgba) };
    const compDec = decodeBrowserRgbaPng(await blobBytes(compRefBlob));
    const compImg = { width: compDec.width, height: compDec.height, rgba: new Uint8Array(compDec.rgba) };

    const host = createLocalWorkflowGenerationHost({
      root: hostRoot,
      templateRoot: hostRoot,
      validateSelection: async () => capabilities,
      executeProvider: async (_session, input) => {
        input.markProviderIssued();
        const req = input.request;
        const currentRec = [...memRuns.values()].find((r) => `reskin-${r.runId}` === req.projectId);
        const matchIdx = currentRec.requests.findIndex((r) => r.operationId === req.operationId);
        const matchReq = currentRec.requests[matchIdx];
        captured.push({
          runId: currentRec.runId,
          templateId: currentRec.templateId,
          outputKind: req.outputKind,
          trackRole: matchReq?.trackRole ?? null,
          trackEntityId: matchReq?.trackEntityId ?? null,
          roles: req.references.map((r) => r.roles[0]),
          shas: req.references.map((r) => r.sha256),
          finalPrompt: req.finalPrompt,
        });
        const bgHex = req.parameters.backgroundColor || '#22cc44';
        if (req.outputKind === 'reskin-design') {
          return { bytes: encodeBrowserRgbaPng(fakeDesignSheet(charImg, null, bgHex)) };
        }
        if (req.outputKind === 'reskin-pose' || req.outputKind === 'reskin-pose-master') {
          const guideBytes = input.resolveArtifact(req.references[0].artifactRef).bytes;
          const guideDec = decodeBrowserRgbaPng(new Uint8Array(guideBytes));
          const srcImg = matchReq?.trackRole === 'companion-pose' ? compImg : charImg;
          const pose = fakePoseImage(
            { width: guideDec.width, height: guideDec.height, rgba: new Uint8Array(guideDec.rgba) },
            srcImg,
            bgHex,
          );
          return { bytes: encodeBrowserRgbaPng(pose) };
        }
        const tpl = all60Templates.find((t) => t.templateId === currentRec.templateId);
        const sheetBlob = memBlobs.get(`${currentRec.runId}:sheet:${matchIdx}`);
        const sheetDec = decodeBrowserRgbaPng(await blobBytes(sheetBlob));
        const placeholders = new Set([
          ...Object.keys(matchReq?.freeParts ?? {}),
          ...(matchReq?.plan.slots ?? []).map((s) => s.regionName).filter((name) => isHead(tpl, name)),
        ]);
        const painted = fakeRepaintFreeSheet(
          { width: sheetDec.width, height: sheetDec.height, rgba: new Uint8Array(sheetDec.rgba) },
          bgHex,
          placeholders,
          matchReq.plan,
        );
        return { bytes: encodeBrowserRgbaPng(painted) };
      },
    });
    const dispatch = (method, pathname, body, searchParams = new URLSearchParams()) =>
      host.dispatch({ method, pathname: `/api/local-workflow-generation${pathname}`, body, searchParams, sessionHash: 'v23-comp-ref-session' });
    const hostDeps = {
      pollMs: 5,
      async prepare(input) {
        const uploadedRefs = [];
        for (const ref of input.references) {
          const bytes = await blobBytes(ref.blob);
          const up = await dispatch('POST', '/references', {
            projectId: input.projectId,
            reference: { imageId: ref.imageId, version: ref.version, sha256: ref.sha256, sourceKind: ref.sourceKind, roles: ref.roles },
            base64: Buffer.from(bytes).toString('base64'),
          });
          assert.equal(up.status, 200, JSON.stringify(up.body));
          uploadedRefs.push(up.body);
        }
        return {
          schemaVersion: 'workflow-generation-1',
          operationId: `op-${crypto.randomUUID()}`,
          projectId: input.projectId,
          outputKind: input.outputKind,
          intent: 'new',
          userPrompt: input.userPrompt,
          correctionPrompt: '',
          ...(input.customFinalPrompt ? { customFinalPrompt: input.customFinalPrompt } : {}),
          ...(input.reskinStylePrompt ? { reskinStylePrompt: input.reskinStylePrompt } : {}),
          finalPrompt: compileWorkflowPrompt({
            outputKind: input.outputKind,
            references: uploadedRefs,
            userPrompt: input.userPrompt,
            correctionPrompt: '',
            ...(input.customFinalPrompt ? { customFinalPrompt: input.customFinalPrompt } : {}),
            ...(input.reskinStylePrompt ? { reskinStylePrompt: input.reskinStylePrompt } : {}),
            richness: 'standard',
            handheldScope: 'include',
            parameters: input.parameters,
            ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
          }),
          styleLockPrompt: STYLE_LOCK_PROMPT,
          styleLockVersion: 'short-style-4.8.1',
          styleLockHash: shaHex(Buffer.from(STYLE_LOCK_PROMPT)),
          styleLockSent: false,
          splitRuleId: null,
          richness: 'standard',
          handheldScope: 'include',
          ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
          ruleHash: shaHex(Buffer.from('reskin')),
          promptLanguage: 'zh',
          model: modelChoice,
          capabilities,
          parameters: input.parameters,
          references: uploadedRefs,
          parentImageId: null,
        };
      },
      async start(frozen) {
        const res = await dispatch('POST', '/requests', frozen);
        assert.equal(res.status, 200, `Host rejected ${frozen.outputKind} (${frozen.references.map((r) => r.roles[0]).join(',')}): ${JSON.stringify(res.body)}`);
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
          const dl = await dispatch('GET', `/requests/${receipt.generationId}/outputs/${out.outputIndex}`, undefined, new URLSearchParams({ projectId: receipt.projectId }));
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

    try {
      for (const [label, tpl, comp] of [
        ['505 mount', tpl505, mount505],
        ['502 phantom', tpl502, phantom502],
      ]) {
        const startIdx = captured.length;
        let rec = await runner.prepareReskinRun({
          template: tpl,
          reference: charBlob,
          companionReferences: { [comp.assetId]: compRefBlob },
          userPrompt: '赤金甲将',
          choice: modelChoice,
          fake: false,
          design: true,
          partMode: 'free',
        });
        assert.deepEqual(rec.companionReferenceAssetIds, [comp.assetId], `[${label}] record.companionReferenceAssetIds persisted`);
        const storedCompBlob = memBlobs.get(`${rec.runId}:companion-reference:${comp.assetId}`);
        assert.ok(storedCompBlob, `[${label}] normalized companion reference blob persisted in storage`);
        const storedCompSha = await sha256OfBlob(storedCompBlob);

        rec = await runner.generateDesign(rec.runId, modelChoice, () => undefined, hostDeps);
        rec = await runner.acceptDesign(rec.runId);
        rec = await runner.drawPose(rec.runId, '', modelChoice, () => undefined, hostDeps);
        rec = await runner.acceptPose(rec.runId);
        rec = await runner.generateReskinRun(rec.runId, modelChoice, () => undefined, hostDeps);
        assert.equal(rec.checkpoint, 'generated', `[${label}] full run completed`);
        const beforeRepaintIdx = captured.length;

        // Step 4 local repaint of a companion region also sends reskin-target-companion!
        const sampleCompRegion = comp.activeRegions[0];
        const repaintOut = await runner.repaintReskinParts(
          rec.runId,
          { regions: [sampleCompRegion], note: '强化寒冰甲片反光', choice: modelChoice },
          () => undefined,
          hostDeps,
        );
        assert.equal(repaintOut.errorCode, null, `[${label}] companion repaint succeeded`);
        rec = repaintOut.record;

        const runCalls = captured.slice(startIdx, beforeRepaintIdx);
        const repaintCalls = captured.slice(beforeRepaintIdx);
        const protagCalls = runCalls.filter((c) => c.trackRole !== 'companion-pose' && c.trackRole !== 'companion-sheet' && c.trackRole !== 'phantom-completion' && c.trackEntityId !== comp.assetId);
        const compPoseCall = runCalls.find((c) => c.trackRole === 'companion-pose' && c.trackEntityId === comp.assetId);
        const compSheetCalls = runCalls.filter((c) => (c.trackRole === 'companion-sheet' || c.trackRole === 'phantom-completion') && c.trackEntityId === comp.assetId);
        assert.equal(repaintCalls.length, 1, `[${label}] Step 4 companion repaint sends exactly 1 request`);
        const compRepaintCall = repaintCalls[0];

        assert.ok(compPoseCall, `[${label}] companion-pose request sent`);
        assert.deepEqual(compPoseCall.roles, ['reskin-assembly-guide', 'reskin-target-companion'], `[${label}] companion-pose sends companion ref instead of protagonist design sheet`);
        assert.equal(compPoseCall.shas[1], storedCompSha, `[${label}] companion-pose sends exact uploaded companion blob SHA-256`);
        assert.equal(compPoseCall.finalPrompt.includes('图0'), false);
        assert.ok(compPoseCall.finalPrompt.includes('坐骑/魂体参考图（图2）'));

        assert.ok(compSheetCalls.length >= 1, `[${label}] at least one companion sheet / phantom completion sent`);
        compSheetCalls.forEach((call, callIdx) => {
          const expectedRoles = callIdx === 0
            ? ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-target-companion']
            : ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-target-companion', 'reskin-style-anchor'];
          assert.deepEqual(
            call.roles,
            expectedRoles,
            `[${label}] companion sheet #${callIdx + 1} uses reskin-target-companion (sheet 1 omits protagonist style anchor; sheet 2+ anchors on companion sheet 1)`,
          );
          assert.equal(call.shas[2], storedCompSha, `[${label}] companion sheet #${callIdx + 1} sends exact uploaded companion blob SHA-256`);
          assert.equal(call.finalPrompt.includes('图0'), false);
        });

        assert.deepEqual(compRepaintCall.roles, ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-target-companion'], `[${label}] Step 4 companion repaint sends reskin-target-companion`);
        assert.equal(compRepaintCall.shas[2], storedCompSha);

        for (const pCall of protagCalls) {
          assert.equal(pCall.roles.includes('reskin-target-companion'), false, `[${label}] protagonist ${pCall.outputKind} must NEVER receive reskin-target-companion`);
          assert.equal(pCall.shas.includes(storedCompSha), false, `[${label}] protagonist ${pCall.outputKind} must NEVER receive companion ref blob`);
        }

        // repeatFromDesign preserves companionReferenceAssetIds and copies the companion reference blob!
        const repeated = await runner.repeatFromDesign(rec.runId);
        assert.deepEqual(repeated.companionReferenceAssetIds, [comp.assetId], `[${label}] repeatFromDesign preserves companionReferenceAssetIds`);
        const repeatedCompBlob = memBlobs.get(`${repeated.runId}:companion-reference:${comp.assetId}`);
        assert.ok(repeatedCompBlob, `[${label}] repeatFromDesign copies companion reference blob`);
        assert.equal(await sha256OfBlob(repeatedCompBlob), storedCompSha);
      }

      console.log('  [Companion Reference E2E] 505 mount + 502 phantom: Pose + Sheet + Repaint + repeatFromDesign + Host SHA-256 isolation = OK');
    } finally {
      fs.rmSync(hostRoot, { recursive: true, force: true });
    }
  },
});

process.exit(process.exitCode ?? 0);

