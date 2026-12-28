#!/usr/bin/env node
// Permanent Regression Smoke Gate (#91 Step 3 Crop/Doodle/Expand + #95 Scheme A Phantom/Companion SkelMesh Widening)
// Exercises on real `502 魔神司马懿` (`custom-c512e00e16e6`) through the real `runner.ts` + `exporter.ts` APIs:
//   1. Step 3 `saveReskinSheetPartOverride` with `boxDelta` (`+25%`) + painted outer-margin silhouette pixels
//      on BOTH a protagonist slot AND a `phantom-completion` slot (`kl_fa5`), `plan.scale !== 1` coordinate scaling,
//      `loadReskinSheetPartOverride` / `loadReskinSheetPartBaseline` round-trip, `resetReskinSheetPartOverride`
//      shrink-back, and re-apply + `generateReskinRun` proving Case 2 `widenInPlace` expands `kl_fa5`'s `SkelMesh`
//      `hullLength` so the painted outer-margin pixels are preserved in the compiled output.
//   2. Step 4 `setReskinPartWiden` (`limit: 0.30, fill: false` and `fill: true`) on BOTH a UV-direct `502` phantom
//      part (`kl_3`) AND a completion phantom part (`kl_fa5`), verifying `view.parts` exposes `expansion.canExpand === true`,
//      `SkelMesh` `hullLength` expands while preserving original interior bone weights & `deform` timelines,
//      `reskinPartPicture` (`1x` & `2x` `SHARP_SCALE`) returns the exact enlarged box, explicit `{ limit: 0 }`
//      override restores original mesh hull, and `collectReskinRunFiles` (`exporter.ts`) succeeds with `0` critical QA errors!

import assert from 'node:assert/strict';
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createNodeOnnxProbabilityPredictor } from './host-modules/nodeOnnxMatting.mjs';
import { codeRoot, readDistCatalog, runTests, templateAssetRoot } from './reskin-test-lib.mjs';

const fflateUrl = pathToFileURL(
  path.resolve(codeRoot, '.toolchain/npm-workspace/node_modules/fflate/esm/index.mjs'),
).href;

// ---- Load shipped + custom templates (including `502 魔神司马懿` `custom-c512e00e16e6`) ----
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
const allTemplates = [...distTemplates, ...customTemplates];

const assetBaseByTemplateId = new Map();
for (const tpl of distTemplates) {
  assetBaseByTemplateId.set(tpl.templateId, path.join(templateAssetRoot, tpl.templateId, tpl.version));
}
for (const { template, filesDir } of customTemplateEntries) {
  assetBaseByTemplateId.set(template.templateId, filesDir);
}

function readAssetBytes(templateId, relativePath) {
  const baseDir = assetBaseByTemplateId.get(templateId);
  if (!baseDir) throw new Error(`Unknown templateId in smoke loader: ${templateId}`);
  const fullPath = path.join(baseDir, ...relativePath.split('/'));
  return new Uint8Array(fs.readFileSync(fullPath));
}

// ---- Minimal virtual ESM shims for browser-only leaf adapters ----
const memRuns = new Map();
const memBlobs = new Map();
globalThis.__RESKIN_EXPAND_WIDEN_SMOKE_STORAGE__ = { memRuns, memBlobs };
globalThis.__RESKIN_EXPAND_WIDEN_SMOKE_TEMPLATES__ = { allTemplates, readAssetBytes };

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
const { memRuns, memBlobs } = globalThis.__RESKIN_EXPAND_WIDEN_SMOKE_STORAGE__;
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
export async function saveBudgetReservation(reservation) { await upsertBudgetReservation(structuredClone(reservation)); }
export async function getBudgetReservation(reservationId) { return getBudgetReservationById(reservationId); }
export async function listStoredBudgetReservations(runId) { return listBudgetReservations(runId ? { runId } : undefined); }
`);

const templateLibraryShimUrl = dataModuleUrl(`
const { allTemplates } = globalThis.__RESKIN_EXPAND_WIDEN_SMOKE_TEMPLATES__;
export async function findCurrentTemplate(templateId) {
  return allTemplates.find((t) => t.templateId === templateId) ?? null;
}
export async function findRunTemplate(templateId, version) {
  return allTemplates.find((t) => t.templateId === templateId && (!version || t.version === version)) ?? null;
}
`);

const staticRepoShimUrl = dataModuleUrl(`
const { readAssetBytes } = globalThis.__RESKIN_EXPAND_WIDEN_SMOKE_TEMPLATES__;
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

// ---- Pixi Spine 3.8 Runtime ----
globalThis.self ??= globalThis;
const quietErr = console.error;
console.error = (...args) => {
  if (!String(args[0]).includes('3.8.75 is deprecated')) quietErr(...args);
};
const npm = (...parts) => pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', ...parts)).href;
const spine = await import(npm('@pixi-spine', 'runtime-3.8', 'lib', 'index.mjs'));
const spineBase = await import(npm('@pixi-spine', 'base', 'lib', 'index.mjs'));
spineBase.settings.yDown = false;

// ---- Production Modules Under Test ----
const { decodeStrictRgbaPng } = await import('../src/modules/image-processing/pngCodec.ts');
const { encodeBrowserRgbaPng } = await import('../src/modules/image-processing/browserPngCodec.ts');
const { parseAtlasText } = await import('../src/modules/reskin/core/atlasWrite.ts');
const { createImage, readRect, writeRect } = await import('../src/modules/reskin/core/image.ts');
const { extractRegionFromAtlasDoc } = await import('../src/modules/reskin/core/sharedLrSplit.ts');
const { meshGeometryDiagnostics, partUses } = await import('../src/modules/reskin/core/widenSkeleton.ts');
const { computeUniformWidenBox, unionPartPlacements } = await import('../src/modules/reskin/runner/partAssembly.ts');
const { collectReskinRunFiles } = await import('../src/modules/reskin/runner/exporter.ts');
const { setNeuralProbabilityPredictor } = await import('../src/modules/reskin/mattingClient.ts');
const { readSkel } = await import('../src/modules/reskin/skel/codec.ts');
const { meshSetupWorldPoints } = await import('../src/modules/reskin/skel/pose.ts');
const { resolveTemplateDnaForPlan } = await import('../src/modules/reskin/requestPlan.ts');
const runner = await import('../src/modules/reskin/runner.ts');

setNeuralProbabilityPredictor(createNodeOnnxProbabilityPredictor(codeRoot));

// ---- Helpers ----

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

async function decodeStraightBlob(blob) {
  const bytes = await blobBytes(blob);
  const decoded = decodeStrictRgbaPng(bytes, { alphaMode: 'straight' });
  return { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) };
}

function decodePmaBytes(pngBytes) {
  const decoded = decodeStrictRgbaPng(pngBytes, { alphaMode: 'associated' });
  return { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) };
}

function rgbaToPngBlob(img) {
  return new Blob([encodeBrowserRgbaPng(img)], { type: 'image/png' });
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

async function decodeRuntimeFromView(view, origBundle) {
  assert.ok(view.runtime, 'view.runtime must exist');
  const skelBytes = view.runtime.skeleton ?? origBundle.skelBytes;
  const atlasText = view.runtime.atlasText ?? origBundle.atlasText;
  const parsedAtlas = parseAtlasText(atlasText);
  const pagesPma = [];
  for (const page of parsedAtlas.pages) {
    const blob = view.runtime.pages?.[page.name] ?? Object.values(view.runtime.pages ?? {})[0];
    assert.ok(blob, `Missing runtime page blob for ${page.name}`);
    pagesPma.push(decodePmaBytes(await blobBytes(blob)));
  }
  return { skelBytes, atlasText, parsedAtlas, pagesPma, doc: readSkel(skelBytes) };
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
  return { atlas, skeletonData, skeleton };
}

function countOpaquePixels(img, minAlpha = 16) {
  let count = 0;
  for (let i = 3; i < img.rgba.length; i += 4) {
    if (img.rgba[i] >= minAlpha) count += 1;
  }
  return count;
}

/** Simulates `SheetPartCropDialog` `+25%` (`handleExpandCanvas(0.25)`) + outer-margin `涂鸦扩展` / `多边形填充` strokes! */
function buildExpandedPaintedSlotEdit(baseSlotRgba) {
  const MAX_SINGLE_SLOT_SIDE = 960;
  const curW = baseSlotRgba.width;
  const curH = baseSlotRgba.height;
  const addPadX = Math.max(0, Math.min(Math.floor((MAX_SINGLE_SLOT_SIDE - curW) / 2), Math.max(8, Math.round((curW * 0.25) / 2))));
  const addPadY = Math.max(0, Math.min(Math.floor((MAX_SINGLE_SLOT_SIDE - curH) / 2), Math.max(8, Math.round((curH * 0.25) / 2))));
  assert.ok(addPadX > 0 && addPadY > 0, `Expected positive +25% padding for ${curW}x${curH}`);

  const nextW = curW + 2 * addPadX;
  const nextH = curH + 2 * addPadY;
  const baselineExpanded = createImage(nextW, nextH);
  writeRect(baselineExpanded, baseSlotRgba, addPadX, addPadY);

  const edited = createImage(nextW, nextH);
  writeRect(edited, baseSlotRgba, addPadX, addPadY);

  // Paint solid emerald outer-margin silhouette bands (`[34, 197, 94, 255]`) extending right up into the newly added outer margin
  // on top, bottom, left, and right while staying at least 2px inside the outer rim so rim-clipping heuristics never flag it!
  const paintRect = (x0, y0, x1, y1) => {
    const sx = Math.max(2, Math.floor(x0));
    const ex = Math.min(nextW - 2, Math.ceil(x1));
    const sy = Math.max(2, Math.floor(y0));
    const ey = Math.min(nextH - 2, Math.ceil(y1));
    let painted = 0;
    for (let y = sy; y < ey; y += 1) {
      for (let x = sx; x < ex; x += 1) {
        const idx = (y * nextW + x) * 4;
        if (edited.rgba[idx + 3] < 220) {
          edited.rgba[idx] = 34;
          edited.rgba[idx + 1] = 197;
          edited.rgba[idx + 2] = 94;
          edited.rgba[idx + 3] = 255;
          painted += 1;
        }
      }
    }
    return painted;
  };

  let addedPixels = 0;
  // Top & bottom outer-margin tabs bridged into central body
  addedPixels += paintRect(nextW * 0.32, 3, nextW * 0.68, addPadY + Math.min(12, Math.floor(curH * 0.2)));
  addedPixels += paintRect(nextW * 0.32, nextH - addPadY - Math.min(12, Math.floor(curH * 0.2)), nextW * 0.68, nextH - 3);
  // Left & right outer-margin tabs bridged into central body
  addedPixels += paintRect(3, nextH * 0.32, addPadX + Math.min(12, Math.floor(curW * 0.2)), nextH * 0.68);
  addedPixels += paintRect(nextW - addPadX - Math.min(12, Math.floor(curW * 0.2)), nextH * 0.32, nextW - 3, nextH * 0.68);
  assert.ok(addedPixels >= 64, `Expected >=64 outer-margin painted pixels, got ${addedPixels}`);

  return {
    addPadX,
    addPadY,
    nextW,
    nextH,
    addedPixels,
    editedImg: edited,
    baselineImg: baselineExpanded,
    editedBlob: rgbaToPngBlob(edited),
    baselineBlob: rgbaToPngBlob(baselineExpanded),
  };
}

function atlasRegionMetaOf(parsedAtlas, regionName) {
  for (const p of parsedAtlas.pages) {
    const reg = p.regions.find((r) => r.name === regionName);
    if (!reg) continue;
    const nums = (k) => (reg.lines.find((l) => l.trimStart().startsWith(`${k}:`))?.split(':')[1]?.split(',').map((v) => Number(v.trim())) ?? []);
    const [sw, sh] = nums('size');
    const [ow, oh] = nums('orig');
    const [ox, oy] = nums('offset');
    return {
      pageName: p.name,
      sizeW: sw || reg.packedWidth,
      sizeH: sh || reg.packedHeight,
      origW: ow || sw || reg.packedWidth,
      origH: oh || sh || reg.packedHeight,
      offsetX: ox || 0,
      offsetY: oy || 0,
    };
  }
  return null;
}

function meshOfUse(doc, use) {
  return doc.skins[use.skin].slots.find((g) => g.slot === use.slot).entries[use.entry].attachment;
}

function entryKeyOfUse(doc, use) {
  return doc.skins[use.skin].slots.find((g) => g.slot === use.slot).entries[use.entry].key;
}

function deformFramesOfUse(doc, use) {
  const key = entryKeyOfUse(doc, use);
  const out = [];
  for (const anim of doc.animations) {
    for (const d of anim.deform) {
      if (d.skin !== use.skin) continue;
      for (const s of d.slots) {
        if (s.slot !== use.slot) continue;
        for (const a of s.attachments) {
          if (a.key === key) out.push({ animName: anim.name, frames: a.frames });
        }
      }
    }
  }
  return out;
}

function entriesPerVertex(mesh) {
  return mesh.vertices.weighted
    ? mesh.vertices.perVertex.map((list) => list.length)
    : new Array(mesh.uvs.length / 2).fill(1);
}

function perVertexDeformOffsets(mesh, frame) {
  const counts = entriesPerVertex(mesh);
  const full = new Float64Array(counts.reduce((sum, c) => sum + c, 0) * 2);
  full.set(frame.values, frame.start);
  let at = 0;
  return counts.map((c) => {
    const slice = [...full.slice(at, at + c * 2)];
    at += c * 2;
    return slice;
  });
}

/**
 * Verifies that `outDoc`'s widened attachment(s) for `regionName`:
 *   - For `SkelMesh`: increased `hullLength` and total vertex count (`outMesh.hullLength > baseMesh.hullLength`),
 *     and preserved EVERY original vertex's setup world position, bone weights (`perVertex`), and `deform` keyframes;
 *   - For `SkelRegion`: enlarged `width` and `height` via `resizeRegionAttachment` while preserving rotation & scale.
 */
function assertWidenedPhantomAttachmentGeometry(baseDoc, outDoc, regionName, options = {}) {
  const { requireMesh = false } = options;
  const baseUses = partUses(baseDoc, regionName);
  const outUses = partUses(outDoc, regionName);
  assert.ok(baseUses.length >= 1, `${regionName} must have >= 1 widenable attachment use`);
  assert.equal(outUses.length, baseUses.length, `${regionName} attachment use count must stay identical`);

  let checkedMeshes = 0;
  let checkedRegions = 0;
  let totalDeformFramesChecked = 0;

  for (let uIdx = 0; uIdx < baseUses.length; uIdx += 1) {
    const bUse = baseUses[uIdx];
    const oUse = outUses[uIdx];
    const bAtt = meshOfUse(baseDoc, bUse);
    const oAtt = meshOfUse(outDoc, oUse);
    if (bAtt.type === 'region') {
      assert.equal(oAtt.type, 'region', `${regionName} RegionAttachment type preserved`);
      assert.ok(
        oAtt.width > bAtt.width && oAtt.height > bAtt.height,
        `${regionName} RegionAttachment dimensions must expand (${bAtt.width}x${bAtt.height} -> ${oAtt.width}x${oAtt.height})`,
      );
      assert.ok(Math.abs(oAtt.rotation - bAtt.rotation) <= 1e-4, `${regionName} RegionAttachment rotation preserved`);
      checkedRegions += 1;
      continue;
    }
    if (bAtt.type !== 'mesh') continue;
    const bMesh = bAtt;
    const oMesh = oAtt;
    assert.equal(oMesh.type, 'mesh', `${regionName} attachment must remain SkelMesh`);
    checkedMeshes += 1;

    assert.ok(
      oMesh.hullLength >= 3 && oMesh.hullLength <= oMesh.uvs.length / 2,
      `${regionName} SkelMesh hullLength must be valid (${oMesh.hullLength})`,
    );
    assert.ok(
      oMesh.uvs.length > bMesh.uvs.length && oMesh.triangles.length > bMesh.triangles.length,
      `${regionName} SkelMesh vertex and triangle count must expand (${bMesh.uvs.length / 2} -> ${oMesh.uvs.length / 2})`,
    );
    const diag = meshGeometryDiagnostics(oMesh);
    assert.equal(diag.hullSelfIntersections, 0, `${regionName} widened SkelMesh must have 0 hull self-intersections`);
    assert.equal(diag.flippedTriangles, 0, `${regionName} widened SkelMesh must have 0 flipped triangles`);
    assert.equal(oMesh.vertices.weighted, bMesh.vertices.weighted, `${regionName} weighted skinning flag preserved`);

    const slotBone = baseDoc.slots[bUse.slot].bone;
    const bWorld = meshSetupWorldPoints(baseDoc, bMesh, slotBone);
    const oWorld = meshSetupWorldPoints(outDoc, oMesh, outDoc.slots[oUse.slot].bone);
    const spanArea = (pts) => {
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
    };
    assert.ok(
      spanArea(oWorld) > spanArea(bWorld),
      `${regionName} SkelMesh world footprint must expand (${spanArea(bWorld).toFixed(1)} -> ${spanArea(oWorld).toFixed(1)})`,
    );

    // Match every original vertex `bi` to its exact preserved counterpart `oi` in `oMesh`
    const oldToNewIdx = new Array(bWorld.length).fill(-1);
    const usedNew = new Set();
    for (let bi = 0; bi < bWorld.length; bi += 1) {
      let bestOi = -1;
      let bestDist = Infinity;
      for (let oi = 0; oi < oWorld.length; oi += 1) {
        if (usedNew.has(oi)) continue;
        const d = Math.hypot(bWorld[bi][0] - oWorld[oi][0], bWorld[bi][1] - oWorld[oi][1]);
        if (d < bestDist) {
          bestDist = d;
          bestOi = oi;
        }
      }
      assert.ok(
        bestOi >= 0 && bestDist <= 1e-2,
        `${regionName} original vertex ${bi} setup world position must be preserved (minDist=${bestDist})`,
      );
      usedNew.add(bestOi);
      oldToNewIdx[bi] = bestOi;

      if (bMesh.vertices.weighted && oMesh.vertices.weighted) {
        const bWeights = bMesh.vertices.perVertex[bi];
        const oWeights = oMesh.vertices.perVertex[bestOi];
        assert.equal(
          oWeights.length,
          bWeights.length,
          `${regionName} vertex ${bi}->${bestOi} bone weight tuple count must match`,
        );
        for (let k = 0; k < bWeights.length; k += 1) {
          assert.equal(oWeights[k][0], bWeights[k][0], `${regionName} vertex ${bi} weight[${k}] bone index preserved`);
          assert.ok(Math.abs(oWeights[k][1] - bWeights[k][1]) <= 1e-3, `${regionName} vertex ${bi} weight[${k}] localX preserved`);
          assert.ok(Math.abs(oWeights[k][2] - bWeights[k][2]) <= 1e-3, `${regionName} vertex ${bi} weight[${k}] localY preserved`);
          assert.ok(Math.abs(oWeights[k][3] - bWeights[k][3]) <= 1e-4, `${regionName} vertex ${bi} weight[${k}] weight preserved`);
        }
      }
    }

    // Verify all `SkelDeform` timeline keyframes preserve original vertex deform offsets!
    const bDeforms = deformFramesOfUse(baseDoc, bUse);
    const oDeforms = deformFramesOfUse(outDoc, oUse);
    assert.equal(oDeforms.length, bDeforms.length, `${regionName} deform timeline count preserved`);
    for (let dIdx = 0; dIdx < bDeforms.length; dIdx += 1) {
      const bTl = bDeforms[dIdx];
      const oTl = oDeforms.find((x) => x.animName === bTl.animName);
      assert.ok(oTl, `${regionName} deform timeline for ${bTl.animName} preserved`);
      assert.equal(oTl.frames.length, bTl.frames.length, `${regionName} ${bTl.animName} deform frame count preserved`);
      for (let fIdx = 0; fIdx < bTl.frames.length; fIdx += 1) {
        totalDeformFramesChecked += 1;
        const bOffsets = perVertexDeformOffsets(bMesh, bTl.frames[fIdx]);
        const oOffsets = perVertexDeformOffsets(oMesh, oTl.frames[fIdx]);
        for (let bi = 0; bi < bOffsets.length; bi += 1) {
          const oi = oldToNewIdx[bi];
          assert.equal(
            oOffsets[oi].length,
            bOffsets[bi].length,
            `${regionName} ${bTl.animName} frame ${fIdx} vertex ${bi} deform tuple length preserved`,
          );
          for (let c = 0; c < bOffsets[bi].length; c += 1) {
            assert.ok(
              Math.abs(oOffsets[oi][c] - bOffsets[bi][c]) <= 1e-3,
              `${regionName} ${bTl.animName} frame ${fIdx} vertex ${bi} deform offset[${c}] preserved (${bOffsets[bi][c]} vs ${oOffsets[oi][c]})`,
            );
          }
        }
      }
    }
  }

  if (requireMesh) {
    assert.ok(checkedMeshes >= 1, `Expected >= 1 SkelMesh attachment on ${regionName}, got ${checkedMeshes}`);
  } else {
    assert.ok(checkedMeshes + checkedRegions >= 1, `Expected >= 1 widened attachment on ${regionName}`);
  }
  return { checkedMeshes, checkedRegions, totalDeformFramesChecked };
}

await runTests({
  async step3BoxExpandRoundTripResetAndStep4PhantomMeshWidenOn502SimaYi() {
    const tpl502 = customTemplates.find((t) => t.templateId === 'custom-c512e00e16e6');
    assert.ok(tpl502, '502 魔神司马懿 (custom-c512e00e16e6) must exist in assets/templates');
    const orig502 = loadOriginalTemplateBundle(tpl502);
    const baseDoc502 = readSkel(orig502.skelBytes);
    const dna502 = resolveTemplateDnaForPlan(tpl502);
    const phantomComp = dna502.companions.find((c) => c.kind === 'phantom_avatar');
    assert.ok(phantomComp, '502 DNA must expose phantom_avatar companion');

    // Confirm `kl_3` (UV-direct head), `kl_4` (UV-direct multi-bone SkelMesh torso), and `kl_fa5` (completion multi-bone SkelMesh strip) are widenable in `502`
    for (const targetPhantom of ['kl_3', 'kl_4', 'kl_fa5']) {
      const uses = partUses(baseDoc502, targetPhantom);
      assert.ok(uses.length >= 1, `${targetPhantom} must have widenable uses in 502`);
    }
    for (const meshPhantom of ['kl_4', 'kl_fa5']) {
      assert.ok(
        partUses(baseDoc502, meshPhantom).some((u) => meshOfUse(baseDoc502, u).type === 'mesh'),
        `${meshPhantom} must be a SkelMesh in 502`,
      );
    }

    // 1. Advance `502` through Step 1 (Design) -> Step 2 (Dual Pose) -> Step 3 (Sheets)
    const charRefBlob = makeThemedCharacterBlob([240, 184, 38], [34, 202, 224]);
    let rec = await runner.prepareReskinRun({
      template: tpl502,
      reference: charRefBlob,
      userPrompt: '金甲苍龙神将，背后巨型金色苍龙魔神魂体法相',
      choice: null,
      fake: true,
      design: true,
      partMode: 'free',
    });
    rec = await runner.generateDesign(rec.runId, null, () => undefined);
    rec = await runner.acceptDesign(rec.runId);
    rec = await runner.drawPose(rec.runId, '', null, () => undefined);
    rec = await runner.acceptPose(rec.runId);
    assert.equal(rec.checkpoint, 'sheets');

    let sheetsView = await runner.loadReskinRunView(rec.runId);
    const protagSheetIdx = sheetsView.sheets.findIndex((s) => !s.trackRole || s.trackRole === 'protagonist');
    const completionSheetIdx = sheetsView.sheets.findIndex(
      (s) => s.trackRole === 'phantom-completion' && s.plan?.slots.some((sl) => sl.regionName === 'kl_fa5'),
    );
    assert.ok(protagSheetIdx >= 0, 'Step 3 must expose protagonist sheet');
    assert.ok(
      completionSheetIdx >= 0,
      `Step 3 phantom-completion sheet must contain kl_fa5 (got completion slots: ${sheetsView.sheets
        .filter((s) => s.trackRole === 'phantom-completion')
        .flatMap((s) => s.plan?.slots.map((sl) => sl.regionName) ?? [])
        .join(', ')})`,
    );

    const protagSheet = sheetsView.sheets[protagSheetIdx];
    const completionSheet = sheetsView.sheets[completionSheetIdx];
    assert.equal(completionSheet.poseDecomposed, null, 'phantom-completion sheet poseDecomposed (Panel ②) is null');
    assert.ok(completionSheet.templateOriginal, 'phantom-completion sheet templateOriginal (Panel ①) must exist');

    // Pick a widenable non-head protagonist slot on `protagSheet` (e.g. `z_qunbai` or `z_shenti`)
    const protagSlotEntry = protagSheet.plan.slots.find(
      (sl) => ['z_qunbai', 'z_shenti', 'z_yaodai'].includes(sl.regionName),
    ) ?? protagSheet.plan.slots.find((sl) => partUses(baseDoc502, sl.regionName).length > 0 && sl.regionName !== 's_tou');
    assert.ok(protagSlotEntry, 'Must find a widenable protagonist slot on Step 3 sheet');
    const protagRegion = protagSlotEntry.regionName;
    const klFa5SlotEntry = completionSheet.plan.slots.find((sl) => sl.regionName === 'kl_fa5');
    assert.ok(klFa5SlotEntry, 'Must find kl_fa5 slot plan on phantom-completion sheet');

    const activeWave0 = Math.max(0, ...rec.requests.filter((r) => r.kind === 'sheet').map((r) => r.group));
    const findWaveSheetReq = (record, regionName) => record.requests.find(
      (r) => r.kind === 'sheet' && r.group === activeWave0 && r.status !== 'cancelled' && r.plan.slots.some((s) => s.regionName === regionName),
    );
    const protagReqBefore = findWaveSheetReq(rec, protagRegion);
    const klFa5ReqBefore = findWaveSheetReq(rec, 'kl_fa5');
    const protagBasePlace1x = structuredClone(protagReqBefore.freeParts[protagRegion]);
    const klFa5BasePlace1x = structuredClone(klFa5ReqBefore.freeParts.kl_fa5);
    const protagScaleBefore = protagReqBefore.plan.scale;
    const klFa5ScaleBefore = klFa5ReqBefore.plan.scale;

    // ---- 2(a): Step 3 `saveReskinSheetPartOverride` (+25% `boxDelta` + outer-margin silhouette pixels) ----
    const protagSrcSheetImg = await decodeStraightBlob(protagSheet.poseDecomposed ?? protagSheet.templateOriginal);
    const protagInitialSlotImg = readRect(
      protagSrcSheetImg,
      protagSlotEntry.x,
      protagSlotEntry.y,
      protagSlotEntry.width,
      protagSlotEntry.height,
    );
    const protagEdit = buildExpandedPaintedSlotEdit(protagInitialSlotImg);

    const klFa5SrcSheetImg = await decodeStraightBlob(completionSheet.poseDecomposed ?? completionSheet.templateOriginal);
    const klFa5InitialSlotImg = readRect(
      klFa5SrcSheetImg,
      klFa5SlotEntry.x,
      klFa5SlotEntry.y,
      klFa5SlotEntry.width,
      klFa5SlotEntry.height,
    );
    const klFa5Edit = buildExpandedPaintedSlotEdit(klFa5InitialSlotImg);

    rec = await runner.saveReskinSheetPartOverride(
      rec.runId,
      protagRegion,
      protagEdit.editedBlob,
      protagEdit.baselineBlob,
      { deltaPadX: protagEdit.addPadX, deltaPadY: protagEdit.addPadY },
    );
    rec = await runner.saveReskinSheetPartOverride(
      rec.runId,
      'kl_fa5',
      klFa5Edit.editedBlob,
      klFa5Edit.baselineBlob,
      { deltaPadX: klFa5Edit.addPadX, deltaPadY: klFa5Edit.addPadY },
    );

    // Verify `plan.scale !== 1` 1x `PartPlacement` scaling in `record.customSheetPartBoxes` & repacked `freeParts`
    const expectedProtagPad1xX = Math.max(1, Math.round(protagEdit.addPadX / (protagSlotEntry.width / protagBasePlace1x.width)));
    const expectedProtagPad1xY = Math.max(1, Math.round(protagEdit.addPadY / (protagSlotEntry.height / protagBasePlace1x.height)));
    const expectedKlFa5Pad1xX = Math.max(1, Math.round(klFa5Edit.addPadX / (klFa5SlotEntry.width / klFa5BasePlace1x.width)));
    const expectedKlFa5Pad1xY = Math.max(1, Math.round(klFa5Edit.addPadY / (klFa5SlotEntry.height / klFa5BasePlace1x.height)));

    assert.deepEqual(rec.customSheetPartBoxes?.[protagRegion], {
      extraPadX: expectedProtagPad1xX,
      extraPadY: expectedProtagPad1xY,
      width: protagBasePlace1x.width + 2 * expectedProtagPad1xX,
      height: protagBasePlace1x.height + 2 * expectedProtagPad1xY,
    });
    assert.deepEqual(rec.customSheetPartBoxes?.kl_fa5, {
      extraPadX: expectedKlFa5Pad1xX,
      extraPadY: expectedKlFa5Pad1xY,
      width: klFa5BasePlace1x.width + 2 * expectedKlFa5Pad1xX,
      height: klFa5BasePlace1x.height + 2 * expectedKlFa5Pad1xY,
    });

    const protagReqExpanded = findWaveSheetReq(rec, protagRegion);
    const klFa5ReqExpanded = findWaveSheetReq(rec, 'kl_fa5');
    assert.equal(protagReqExpanded.freeParts[protagRegion].width, protagBasePlace1x.width + 2 * expectedProtagPad1xX);
    assert.equal(protagReqExpanded.freeParts[protagRegion].offsetX, protagBasePlace1x.offsetX - expectedProtagPad1xX);
    assert.equal(klFa5ReqExpanded.freeParts.kl_fa5.width, klFa5BasePlace1x.width + 2 * expectedKlFa5Pad1xX);
    assert.equal(klFa5ReqExpanded.freeParts.kl_fa5.offsetX, klFa5BasePlace1x.offsetX - expectedKlFa5Pad1xX);

    // Verify `loadReskinSheetPartOverride` & `loadReskinSheetPartBaseline` round-trip pixel-for-pixel!
    const loadedProtagOverride = await runner.loadReskinSheetPartOverride(rec.runId, protagRegion);
    const loadedKlFa5Override = await runner.loadReskinSheetPartOverride(rec.runId, 'kl_fa5');
    const loadedKlFa5Baseline = await runner.loadReskinSheetPartBaseline(rec.runId, 'kl_fa5');
    assert.ok(loadedProtagOverride && loadedKlFa5Override && loadedKlFa5Baseline, 'Override & baseline blobs must round-trip');
    const decodedProtagOverride = await decodeStraightBlob(loadedProtagOverride);
    const decodedKlFa5Override = await decodeStraightBlob(loadedKlFa5Override);
    const decodedKlFa5Baseline = await decodeStraightBlob(loadedKlFa5Baseline);
    assert.equal(decodedProtagOverride.width, protagEdit.nextW);
    assert.equal(decodedProtagOverride.height, protagEdit.nextH);
    assert.equal(decodedKlFa5Override.width, klFa5Edit.nextW);
    assert.equal(decodedKlFa5Override.height, klFa5Edit.nextH);
    assert.ok(
      countOpaquePixels(decodedKlFa5Override) >= countOpaquePixels(decodedKlFa5Baseline) + klFa5Edit.addedPixels - 2,
      'loadReskinSheetPartOverride on phantom-completion kl_fa5 must preserve painted outer-margin pixels',
    );

    // ---- `resetReskinSheetPartOverride` shrink-back verification ----
    rec = await runner.resetReskinSheetPartOverride(rec.runId, protagRegion);
    rec = await runner.resetReskinSheetPartOverride(rec.runId, 'kl_fa5');
    assert.equal(rec.customSheetPartOverrides, undefined, 'customSheetPartOverrides cleared after reset');
    assert.equal(rec.customSheetPartBoxes, undefined, 'customSheetPartBoxes cleared after reset');
    assert.equal(await runner.loadReskinSheetPartOverride(rec.runId, protagRegion), null);
    assert.equal(await runner.loadReskinSheetPartOverride(rec.runId, 'kl_fa5'), null);

    const protagReqReset = findWaveSheetReq(rec, protagRegion);
    const klFa5ReqReset = findWaveSheetReq(rec, 'kl_fa5');
    assert.deepEqual(protagReqReset.freeParts[protagRegion], protagBasePlace1x, 'Protagonist slot placement shrinks back 1:1 on reset');
    assert.deepEqual(klFa5ReqReset.freeParts.kl_fa5, klFa5BasePlace1x, 'kl_fa5 slot placement shrinks back 1:1 on reset');
    assert.equal(protagReqReset.plan.scale, protagScaleBefore, 'Protagonist sheet scale restored after shrink-back');
    assert.equal(klFa5ReqReset.plan.scale, klFa5ScaleBefore, 'phantom-completion sheet scale restored after shrink-back');

    // ---- Re-apply Step 3 overrides & run `generateReskinRun` -> verify Scheme A Case 2 `widenInPlace` on `kl_fa5`! ----
    rec = await runner.saveReskinSheetPartOverride(
      rec.runId,
      protagRegion,
      protagEdit.editedBlob,
      protagEdit.baselineBlob,
      { deltaPadX: protagEdit.addPadX, deltaPadY: protagEdit.addPadY },
    );
    rec = await runner.saveReskinSheetPartOverride(
      rec.runId,
      'kl_fa5',
      klFa5Edit.editedBlob,
      klFa5Edit.baselineBlob,
      { deltaPadX: klFa5Edit.addPadX, deltaPadY: klFa5Edit.addPadY },
    );

    const expandedKlFa5Place1x = structuredClone(findWaveSheetReq(rec, 'kl_fa5').freeParts.kl_fa5);
    rec = await runner.generateReskinRun(rec.runId, null, () => undefined);
    assert.equal(rec.checkpoint, 'generated');
    assert.equal(rec.errorCode, null);

    let genView = await runner.loadReskinRunView(rec.runId);
    const case2Bundle = await decodeRuntimeFromView(genView, orig502);
    const origKlFa5 = orig502.originals.get('kl_fa5');
    assert.ok(origKlFa5, 'orig kl_fa5 must exist');

    // Case 2 assertion: `kl_fa5`'s `SkelMesh` `hullLength` automatically expanded via `widenInPlace` without Step 4 `partWiden`!
    const case2MeshCheck = assertWidenedPhantomAttachmentGeometry(baseDoc502, case2Bundle.doc, 'kl_fa5', { requireMesh: true });
    const case2Scale = genView.record.outputScale ?? 1;
    const klFa5AtlasCase2 = atlasRegionMetaOf(case2Bundle.parsedAtlas, 'kl_fa5');
    assert.ok(klFa5AtlasCase2, 'kl_fa5 must exist in compiled atlas');
    assert.ok(
      klFa5AtlasCase2.origW >= expandedKlFa5Place1x.width * case2Scale
      && klFa5AtlasCase2.origH >= expandedKlFa5Place1x.height * case2Scale,
      `Case 2 widened kl_fa5 atlas orig (${klFa5AtlasCase2.origW}x${klFa5AtlasCase2.origH}) must cover expanded freeBox * ${case2Scale} (${expandedKlFa5Place1x.width * case2Scale}x${expandedKlFa5Place1x.height * case2Scale})`,
    );

    // Confirm painted outer-margin pixels on `kl_fa5` are preserved in the compiled atlas texture outside `(0, 0, origW, origH)`!
    const klFa5CompiledCase2 = extractRegionFromAtlasDoc(case2Bundle.parsedAtlas, case2Bundle.pagesPma, 'kl_fa5');
    const innerOffsetX = Math.round(((klFa5CompiledCase2.width / case2Scale) - origKlFa5.width) / 2) * case2Scale;
    const innerOffsetY = Math.round(((klFa5CompiledCase2.height / case2Scale) - origKlFa5.height) / 2) * case2Scale;
    let outerMarginOpaqueCase2 = 0;
    for (let y = 0; y < klFa5CompiledCase2.height; y += 1) {
      for (let x = 0; x < klFa5CompiledCase2.width; x += 1) {
        if (klFa5CompiledCase2.rgba[(y * klFa5CompiledCase2.width + x) * 4 + 3] < 32) continue;
        const inOrigRect = x >= innerOffsetX
          && x < innerOffsetX + origKlFa5.width * case2Scale
          && y >= innerOffsetY
          && y < innerOffsetY + origKlFa5.height * case2Scale;
        if (!inOrigRect) outerMarginOpaqueCase2 += 1;
      }
    }
    assert.ok(
      outerMarginOpaqueCase2 >= 24,
      `Case 2 compiled kl_fa5 texture must preserve outer-margin painted pixels (got ${outerMarginOpaqueCase2})`,
    );

    // ---- 2(b): Step 4 `setReskinPartWiden` (`limit: 0.30`, `fill: false` & `fill: true`) on `kl_3` & `kl_4` (UV-direct) + `kl_fa5` (completion) ----
    const partMapInitial = new Map(genView.parts.map((p) => [p.regionName, p]));
    const viewKl3Initial = partMapInitial.get('kl_3');
    const viewKl4Initial = partMapInitial.get('kl_4');
    const viewKlFa5Initial = partMapInitial.get('kl_fa5');
    assert.ok(viewKl3Initial && viewKl4Initial && viewKlFa5Initial, 'view.parts must expose kl_3, kl_4 (UV-direct) and kl_fa5 (completion)');
    assert.equal(viewKl3Initial.expansion?.canExpand, true, 'kl_3 must expose expansion.canExpand === true');
    assert.equal(viewKl4Initial.expansion?.canExpand, true, 'kl_4 must expose expansion.canExpand === true');
    assert.equal(viewKlFa5Initial.expansion?.canExpand, true, 'kl_fa5 must expose expansion.canExpand === true');
    assert.equal(viewKl3Initial.trackKind, 'phantom_avatar');
    assert.equal(viewKl4Initial.trackKind, 'phantom_avatar');
    assert.equal(viewKlFa5Initial.trackKind, 'phantom_avatar');

    const origKl3 = orig502.originals.get('kl_3');
    const origKl4 = orig502.originals.get('kl_4');
    const expectedKl3Box = computeUniformWidenBox(origKl3.width, origKl3.height, 0.30);
    const expectedKl4Box = computeUniformWidenBox(origKl4.width, origKl4.height, 0.30);
    const expectedKlFa5Box = unionPartPlacements(
      expandedKlFa5Place1x,
      computeUniformWidenBox(origKlFa5.width, origKlFa5.height, 0.30),
    );

    // First: `limit: 0.30, fill: false` (transparent outer ring, mesh/region still pushed out by `buildDilatedShapeMask`!)
    await runner.setReskinSharp(rec.runId, false);
    await runner.setReskinPartWiden(rec.runId, 'kl_3', { limit: 0.30, fill: false });
    await runner.setReskinPartWiden(rec.runId, 'kl_4', { limit: 0.30, fill: false });
    await runner.setReskinPartWiden(rec.runId, 'kl_fa5', { limit: 0.30, fill: false });

    let viewNoFill = await runner.loadReskinRunView(rec.runId);
    const bundleNoFill1x = await decodeRuntimeFromView(viewNoFill, orig502);
    const partKl3NoFill = viewNoFill.parts.find((p) => p.regionName === 'kl_3');
    const partKl4NoFill = viewNoFill.parts.find((p) => p.regionName === 'kl_4');
    const partKlFa5NoFill = viewNoFill.parts.find((p) => p.regionName === 'kl_fa5');
    assert.deepEqual(partKl3NoFill.expansion, { canExpand: true, source: 'part', limit: 0.3, fill: false });
    assert.deepEqual(partKl4NoFill.expansion, { canExpand: true, source: 'part', limit: 0.3, fill: false });
    assert.deepEqual(partKlFa5NoFill.expansion, { canExpand: true, source: 'part', limit: 0.3, fill: false });

    assertWidenedPhantomAttachmentGeometry(baseDoc502, bundleNoFill1x.doc, 'kl_3');
    const kl4MeshCheckNoFill = assertWidenedPhantomAttachmentGeometry(baseDoc502, bundleNoFill1x.doc, 'kl_4', { requireMesh: true });
    const klFa5MeshCheckNoFill = assertWidenedPhantomAttachmentGeometry(baseDoc502, bundleNoFill1x.doc, 'kl_fa5', { requireMesh: true });

    const kl3Pic1xNoFill = await decodeStraightBlob(await runner.reskinPartPicture(rec.runId, 'kl_3'));
    const kl4Pic1xNoFill = await decodeStraightBlob(await runner.reskinPartPicture(rec.runId, 'kl_4'));
    const klFa5Pic1xNoFill = await decodeStraightBlob(await runner.reskinPartPicture(rec.runId, 'kl_fa5'));
    assert.equal(kl3Pic1xNoFill.width, expectedKl3Box.width);
    assert.equal(kl3Pic1xNoFill.height, expectedKl3Box.height);
    assert.equal(kl4Pic1xNoFill.width, expectedKl4Box.width);
    assert.equal(kl4Pic1xNoFill.height, expectedKl4Box.height);
    assert.equal(klFa5Pic1xNoFill.width, expectedKlFa5Box.width);
    assert.equal(klFa5Pic1xNoFill.height, expectedKlFa5Box.height);

    // Second: `limit: 0.30, fill: true` (edge-filled outer ring at both `1x` and `2x` `SHARP_SCALE`!)
    await runner.setReskinPartWiden(rec.runId, 'kl_3', { limit: 0.30, fill: true });
    await runner.setReskinPartWiden(rec.runId, 'kl_4', { limit: 0.30, fill: true });
    await runner.setReskinPartWiden(rec.runId, 'kl_fa5', { limit: 0.30, fill: true });

    let viewFill1x = await runner.loadReskinRunView(rec.runId);
    const bundleFill1x = await decodeRuntimeFromView(viewFill1x, orig502);
    assert.deepEqual(
      viewFill1x.parts.find((p) => p.regionName === 'kl_3').expansion,
      { canExpand: true, source: 'part', limit: 0.3, fill: true },
    );
    assert.deepEqual(
      viewFill1x.parts.find((p) => p.regionName === 'kl_4').expansion,
      { canExpand: true, source: 'part', limit: 0.3, fill: true },
    );
    assert.deepEqual(
      viewFill1x.parts.find((p) => p.regionName === 'kl_fa5').expansion,
      { canExpand: true, source: 'part', limit: 0.3, fill: true },
    );
    assertWidenedPhantomAttachmentGeometry(baseDoc502, bundleFill1x.doc, 'kl_3');
    assertWidenedPhantomAttachmentGeometry(baseDoc502, bundleFill1x.doc, 'kl_4', { requireMesh: true });
    assertWidenedPhantomAttachmentGeometry(baseDoc502, bundleFill1x.doc, 'kl_fa5', { requireMesh: true });

    const kl3Pic1xFill = await decodeStraightBlob(await runner.reskinPartPicture(rec.runId, 'kl_3'));
    const kl4Pic1xFill = await decodeStraightBlob(await runner.reskinPartPicture(rec.runId, 'kl_4'));
    const klFa5Pic1xFill = await decodeStraightBlob(await runner.reskinPartPicture(rec.runId, 'kl_fa5'));
    assert.equal(kl3Pic1xFill.width, expectedKl3Box.width);
    assert.equal(kl3Pic1xFill.height, expectedKl3Box.height);
    assert.equal(kl4Pic1xFill.width, expectedKl4Box.width);
    assert.equal(kl4Pic1xFill.height, expectedKl4Box.height);
    assert.equal(klFa5Pic1xFill.width, expectedKlFa5Box.width);
    assert.equal(klFa5Pic1xFill.height, expectedKlFa5Box.height);
    assert.ok(
      countOpaquePixels(kl3Pic1xFill) > countOpaquePixels(kl3Pic1xNoFill),
      `kl_3 fill=true must edge-fill outer ring (${countOpaquePixels(kl3Pic1xNoFill)} -> ${countOpaquePixels(kl3Pic1xFill)} opaque px)`,
    );
    assert.ok(
      countOpaquePixels(kl4Pic1xFill) > countOpaquePixels(kl4Pic1xNoFill),
      `kl_4 fill=true must edge-fill outer ring (${countOpaquePixels(kl4Pic1xNoFill)} -> ${countOpaquePixels(kl4Pic1xFill)} opaque px)`,
    );
    assert.ok(
      countOpaquePixels(klFa5Pic1xFill) > countOpaquePixels(klFa5Pic1xNoFill),
      `kl_fa5 fill=true must edge-fill outer ring (${countOpaquePixels(klFa5Pic1xNoFill)} -> ${countOpaquePixels(klFa5Pic1xFill)} opaque px)`,
    );

    // Switch to `2x` (`SHARP_SCALE`) and verify `reskinPartPicture`, compiled `2x` runtime in Pixi Spine 3.8, and `collectReskinRunFiles`!
    rec = await runner.setReskinSharp(rec.runId, true);
    assert.equal(rec.outputScale, 2, '502 outputScale must upgrade cleanly to 2x SHARP_SCALE with widened phantom parts');

    const kl3Pic2xFill = await decodeStraightBlob(await runner.reskinPartPicture(rec.runId, 'kl_3'));
    const kl4Pic2xFill = await decodeStraightBlob(await runner.reskinPartPicture(rec.runId, 'kl_4'));
    const klFa5Pic2xFill = await decodeStraightBlob(await runner.reskinPartPicture(rec.runId, 'kl_fa5'));
    assert.equal(kl3Pic2xFill.width, expectedKl3Box.width * 2);
    assert.equal(kl3Pic2xFill.height, expectedKl3Box.height * 2);
    assert.equal(kl4Pic2xFill.width, expectedKl4Box.width * 2);
    assert.equal(kl4Pic2xFill.height, expectedKl4Box.height * 2);
    assert.equal(klFa5Pic2xFill.width, expectedKlFa5Box.width * 2);
    assert.equal(klFa5Pic2xFill.height, expectedKlFa5Box.height * 2);

    const viewFill2x = await runner.loadReskinRunView(rec.runId);
    const bundleFill2x = await decodeRuntimeFromView(viewFill2x, orig502);
    const pixi2x = buildPixiRuntime(bundleFill2x.skelBytes, bundleFill2x.atlasText, bundleFill2x.pagesPma);
    for (const animName of ['idle', 'attack', 'skill1', 'hit']) {
      const anim = pixi2x.skeletonData.findAnimation(animName);
      if (!anim) continue;
      pixi2x.skeleton.setToSetupPose();
      anim.apply(pixi2x.skeleton, 0, Math.min(0.45, anim.duration * 0.5), false, [], 1, 0, 0);
      pixi2x.skeleton.updateWorldTransform();
      for (const slot of pixi2x.skeleton.slots) {
        const att = slot.getAttachment();
        if (!att || typeof att.computeWorldVertices !== 'function' || !att.worldVerticesLength) continue;
        const buf = new Float32Array(att.worldVerticesLength);
        att.computeWorldVertices(slot, 0, buf.length, buf, 0, 2);
        for (let i = 0; i < buf.length; i += 1) {
          assert.ok(Number.isFinite(buf[i]), `Non-finite world vertex in ${animName} slot ${slot.data.name}`);
        }
      }
    }

    // Verify `collectReskinRunFiles` (`exporter.ts`) succeeds with `0` critical QA errors!
    const exported2x = await collectReskinRunFiles(rec.runId);
    assert.ok(exported2x.record.differentialQa, 'collectReskinRunFiles must record differentialQa summary');
    assert.equal(exported2x.record.differentialQa.critical, false, 'differentialQa.critical must be false (0 critical QA errors)');
    assert.equal(exported2x.record.differentialQa.pixiCrossChecked, true, 'differentialQa must cross-check in Pixi Spine 3.8');
    assert.equal(typeof exported2x.record.differentialQa.maxPixiWorldDiff, 'number', 'maxPixiWorldDiff must be numeric');
    assert.ok(
      exported2x.record.differentialQa.maxPixiWorldDiff <= 0.01,
      `maxPixiWorldDiff must be <= 0.01, got ${exported2x.record.differentialQa.maxPixiWorldDiff}`,
    );
    assert.ok(exported2x.files['manifest.json'], 'Exported files must include manifest.json');

    // Also verify explicit `{ limit: 0 }` override on `kl_fa5` cleanly disables Case 2 auto-widening back to original hullLength!
    await runner.setReskinPartWiden(rec.runId, 'kl_fa5', { limit: 0 });
    const viewZeroKlFa5 = await runner.loadReskinRunView(rec.runId);
    const bundleZeroKlFa5 = await decodeRuntimeFromView(viewZeroKlFa5, orig502);
    for (const u of partUses(baseDoc502, 'kl_fa5')) {
      const bM = meshOfUse(baseDoc502, u);
      const oM = meshOfUse(bundleZeroKlFa5.doc, u);
      assert.equal(oM.hullLength, bM.hullLength, 'Explicit limit=0 on kl_fa5 restores original SkelMesh hullLength');
    }

    console.log(
      `  [502 Expand & Phantom Widen] protag=${protagRegion} (+${expectedProtagPad1xX}x${expectedProtagPad1xY} 1x px) kl_fa5=(+${expectedKlFa5Pad1xX}x${expectedKlFa5Pad1xY} 1x px, case2OuterPx=${outerMarginOpaqueCase2}, meshes=${case2MeshCheck.checkedMeshes}); kl_3=${kl3Pic2xFill.width}x${kl3Pic2xFill.height}@2x, kl_4=${kl4Pic2xFill.width}x${kl4Pic2xFill.height}@2x (deformFrames=${kl4MeshCheckNoFill.totalDeformFramesChecked}), kl_fa5=${klFa5Pic2xFill.width}x${klFa5Pic2xFill.height}@2x (deformFrames=${klFa5MeshCheckNoFill.totalDeformFramesChecked}); diffQa critical=${exported2x.record.differentialQa.critical} maxPixiWorldDiff=${exported2x.record.differentialQa.maxPixiWorldDiff}`,
    );
  },
});

process.exit(process.exitCode ?? 0);
