#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ownPath = fileURLToPath(import.meta.url);
const codeRoot = path.resolve(path.dirname(ownPath), '..');
const projectRoot = path.dirname(codeRoot);
const DEFAULT_MAX_DECODED_BYTES = 768 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 180_000;
const WORKFLOW_PSD_ASSET_VERSION = 'workflow-psd-assets-v2';

export const DEFAULT_WORKFLOW_PSD_TEMPLATES = [
  '205张让', '216火攻兵1', '217双刀兵', '222短刀兵', '500魔神张飞', '501魔神诸葛亮', '505魔神马超',
  '506魔神张角', '6013孙尚香', '6014蔡文姬', '6018董卓', '6019甄姬', '6020貂蝉',
  '6025关羽', '6028吕布', '主角1', '主角2',
].map((templateId) => ({ templateId, directory: templateId }));

export async function buildWorkflowPsdAssets({
  assetRoot = path.join(projectRoot, 'assets/backup'),
  outputRoot = path.join(codeRoot, '.cache/template-assets/workflow-psd'),
  cacheRoot = path.join(codeRoot, '.cache/workflow-psd-source'),
  templates = DEFAULT_WORKFLOW_PSD_TEMPLATES,
  templateIds,
  pythonPath = path.join(codeRoot, '.toolchain/python/python.exe'),
  workerPath = path.join(codeRoot, 'workers/psd-indexer/index_psd.py'),
  maxDecodedBytes = DEFAULT_MAX_DECODED_BYTES,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  assetRoot = path.resolve(assetRoot);
  outputRoot = path.resolve(outputRoot);
  cacheRoot = path.resolve(cacheRoot);
  assertInside(codeRoot, outputRoot, 'PSD output root');
  assertInside(path.join(codeRoot, '.cache'), cacheRoot, 'PSD cache root');
  if (path.basename(outputRoot) !== 'workflow-psd' || path.basename(cacheRoot) !== 'workflow-psd-source') fail('WORKFLOW_PSD_ROOT_INVALID');
  if (!Number.isSafeInteger(maxDecodedBytes) || maxDecodedBytes < 1 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) fail('WORKFLOW_PSD_LIMIT_INVALID');
  await rejectSymlink(assetRoot);
  await rejectSymlink(pythonPath);
  await rejectSymlink(workerPath);
  await mkdir(cacheRoot, { recursive: true });
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });
  const declarations = normalizeDeclarations(templates, templateIds);
  const indexerHash = await sha256File(workerPath);
  const catalog = { schemaVersion: 1, generatedBy: WORKFLOW_PSD_ASSET_VERSION, templates: [] };
  let documentCount = 0;
  let layerCount = 0;
  let reusedDocumentCount = 0;
  for (const declaration of declarations) {
    const templateRoot = contained(assetRoot, path.join(assetRoot, declaration.directory));
    const documents = [];
    const issues = [];
    let entries;
    try {
      await rejectSymlink(templateRoot);
      entries = await readdir(templateRoot, { withFileTypes: true });
    } catch {
      catalog.templates.push({ templateId: declaration.templateId, status: 'unavailable', issues: ['TEMPLATE_DIRECTORY_UNAVAILABLE'], documents: [] });
      continue;
    }
    const psdEntries = entries.filter((entry) => entry.isFile() && /\.psd$/iu.test(entry.name)).sort((left, right) => compareCodePoints(left.name, right.name));
    if (psdEntries.length === 0) issues.push('PSD_MISSING');
    for (const entry of psdEntries) {
      const psdPath = contained(templateRoot, path.join(templateRoot, entry.name));
      try {
        await rejectSymlink(psdPath);
        const sourceHash = await sha256File(psdPath);
        const cacheKey = sha256Text([declaration.templateId, entry.name, sourceHash, indexerHash, WORKFLOW_PSD_ASSET_VERSION].join('\0'));
        const documentId = `psd-document-${cacheKey.slice(7, 31)}`;
        const cacheDirectory = contained(cacheRoot, path.join(cacheRoot, cacheKey));
        const before = await fileSnapshot(psdPath);
        let manifest = await readReusableManifest(cacheDirectory, { sourceHash, indexerHash, documentId });
        let reused = true;
        if (!manifest) {
          manifest = await extractDocument({
            templateId: declaration.templateId,
            templateRoot,
            psdPath,
            relativePath: entry.name,
            sourceHash,
            indexerHash,
            documentId,
            cacheDirectory,
            cacheRoot,
            pythonPath,
            workerPath,
            maxDecodedBytes,
            timeoutMs,
          });
          reused = false;
        }
        const after = await fileSnapshot(psdPath);
        if (JSON.stringify(before) !== JSON.stringify(after)) fail('WORKFLOW_PSD_SOURCE_CHANGED');
        const publicDirectory = contained(outputRoot, path.join(outputRoot, declaration.templateId, documentId));
        await copyGeneratedDirectory(cacheDirectory, publicDirectory);
        const manifestUrl = assetUrl(declaration.templateId, documentId, 'manifest.json');
        documents.push({
          documentId,
          relativePath: entry.name,
          sourceHash,
          width: manifest.document.width,
          height: manifest.document.height,
          layerCount: manifest.layers.length,
          manifestUrl,
        });
        documentCount += 1;
        layerCount += manifest.layers.length;
        if (reused) reusedDocumentCount += 1;
      } catch (error) {
        issues.push(`PSD_INDEX_FAILED:${entry.name}:${safeCode(error)}`);
      }
    }
    catalog.templates.push({
      templateId: declaration.templateId,
      status: documents.length > 0 ? 'ready' : 'unavailable',
      issues,
      documents,
    });
  }
  catalog.templates.sort((left, right) => compareCodePoints(left.templateId, right.templateId));
  await writeFile(path.join(outputRoot, 'catalog.json'), `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
  return { outputRoot, catalog, documentCount, layerCount, reusedDocumentCount };
}

async function extractDocument(input) {
  const stage = contained(input.cacheRoot, path.join(input.cacheRoot, `.${path.basename(input.cacheDirectory)}.${process.pid}.${Date.now()}.stage`));
  await mkdir(stage, { recursive: false });
  const requestPath = path.join(stage, 'request.json');
  const resultPath = path.join(stage, 'result.json');
  const artifactsRoot = path.join(stage, 'worker');
  await mkdir(artifactsRoot, { recursive: true });
  const request = {
    schemaVersion: 'psd-index-request-1',
    templateKey: input.templateId,
    templateRoot: input.templateRoot,
    psdPath: input.psdPath,
    psdFileSha256: input.sourceHash.slice(7),
    stageRoot: artifactsRoot,
    limits: { maxDecodedBytes: input.maxDecodedBytes },
  };
  await writeFile(requestPath, `${JSON.stringify(request)}\n`, 'utf8');
  try {
    await runWorker(input.pythonPath, input.workerPath, requestPath, resultPath, input.timeoutMs);
    const result = JSON.parse(await readFile(resultPath, 'utf8'));
    if (result?.schemaVersion !== 'psd-worker-result-1' || result.status !== 'succeeded' || !Array.isArray(result.layers)
      || !Number.isSafeInteger(result.document?.width) || !Number.isSafeInteger(result.document?.height)) {
      const error = new Error(result?.error?.safeMessage ?? 'PSD indexer returned an invalid result.');
      error.code = result?.error?.code ?? 'WORKFLOW_PSD_WORKER_RESULT_INVALID';
      throw error;
    }
    const layersDirectory = path.join(stage, 'layers');
    await mkdir(layersDirectory, { recursive: true });
    const layers = [];
    for (const layer of result.layers) {
      const bounds = layer.bounds;
      if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger)
        || bounds.width < 1 || bounds.height < 1 || !Number.isSafeInteger(layer.layerOrder)) fail('WORKFLOW_PSD_LAYER_INVALID');
      const layerId = `psd-layer-${sha256Text([input.documentId, layer.normalizedTreePath, layer.siblingOrdinal, layer.kind, bounds.x, bounds.y, bounds.width, bounds.height].join('\0')).slice(7, 31)}`;
      const source = contained(artifactsRoot, path.join(artifactsRoot, ...String(layer.rgba.artifactRef).split('/')));
      if (await sha256File(source) !== `sha256-${layer.rgba.sha256}`) fail('WORKFLOW_PSD_LAYER_HASH_MISMATCH');
      const targetName = `${layerId}.png`;
      const target = path.join(layersDirectory, targetName);
      await copyFile(source, target);
      layers.push({
        layerId,
        documentId: input.documentId,
        name: String(layer.name),
        treePath: String(layer.treePath),
        order: layer.layerOrder,
        traversalIndex: layer.traversalIndex,
        bounds,
        visible: Boolean(layer.visible),
        kind: String(layer.kind),
        rgbaHash: `sha256-${layer.rgbaContentHash}`,
        rgba: {
          url: assetUrl(input.templateId, input.documentId, `layers/${targetName}`),
          sha256: `sha256-${layer.rgba.sha256}`,
          byteLength: layer.rgba.byteLength,
          width: layer.width,
          height: layer.height,
        },
      });
    }
    layers.sort((left, right) => left.order - right.order || compareCodePoints(left.layerId, right.layerId));
    const manifest = {
      schemaVersion: 1,
      document: {
        templateId: input.templateId,
        documentId: input.documentId,
        relativePath: input.relativePath,
        sourceHash: input.sourceHash,
        width: result.document.width,
        height: result.document.height,
        colorMode: String(result.document.colorMode),
        depth: result.document.depth,
      },
      composition: 'source-rgba-over-original-canvas-v1',
      indexerHash: input.indexerHash,
      layers,
    };
    await writeFile(path.join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    await rm(artifactsRoot, { recursive: true, force: true });
    await rm(requestPath, { force: true });
    await rm(resultPath, { force: true });
    if (await exists(input.cacheDirectory)) await rm(input.cacheDirectory, { recursive: true, force: true });
    await rename(stage, input.cacheDirectory);
    return manifest;
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

async function readReusableManifest(cacheDirectory, expected) {
  try {
    const manifest = JSON.parse(await readFile(path.join(cacheDirectory, 'manifest.json'), 'utf8'));
    if (manifest?.schemaVersion !== 1 || manifest.document?.sourceHash !== expected.sourceHash
      || manifest.document?.documentId !== expected.documentId || manifest.indexerHash !== expected.indexerHash
      || manifest.composition !== 'source-rgba-over-original-canvas-v1' || !Array.isArray(manifest.layers)) return null;
    for (const layer of manifest.layers) {
      const filename = contained(cacheDirectory, path.join(cacheDirectory, 'layers', `${layer.layerId}.png`));
      const info = await stat(filename);
      if (!info.isFile() || info.size !== layer.rgba.byteLength || await sha256File(filename) !== layer.rgba.sha256) return null;
    }
    return manifest;
  } catch {
    return null;
  }
}

async function copyGeneratedDirectory(source, target) {
  await mkdir(target, { recursive: true });
  const entries = await readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) fail('WORKFLOW_PSD_CACHE_SYMLINK_FORBIDDEN');
    const from = contained(source, path.join(source, entry.name));
    const to = contained(target, path.join(target, entry.name));
    if (entry.isDirectory()) await copyGeneratedDirectory(from, to);
    else if (entry.isFile()) await copyFile(from, to);
  }
}

function runWorker(pythonPath, workerPath, requestPath, resultPath, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonPath, [workerPath, '--request', requestPath, '--output', resultPath], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { if (stderr.length < 16_384) stderr += chunk.toString(); });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else {
        const error = new Error(stderr || `PSD indexer exited with code ${code}.`);
        error.code = code === null ? 'WORKFLOW_PSD_WORKER_TIMEOUT' : 'WORKFLOW_PSD_WORKER_FAILED';
        reject(error);
      }
    });
  });
}

function normalizeDeclarations(templates, templateIds) {
  if (!Array.isArray(templates)) fail('WORKFLOW_PSD_TEMPLATES_INVALID');
  const selected = templateIds === undefined ? null : new Set(templateIds);
  if (selected && [...selected].some((value) => typeof value !== 'string' || !value)) fail('WORKFLOW_PSD_TEMPLATE_IDS_INVALID');
  return templates.filter((entry) => !selected || selected.has(entry.templateId)).map((entry) => {
    if (!entry || typeof entry.templateId !== 'string' || !entry.templateId || typeof entry.directory !== 'string' || !entry.directory
      || /[\\/\0]/u.test(entry.templateId) || /[\\/\0]/u.test(entry.directory)) fail('WORKFLOW_PSD_TEMPLATE_INVALID');
    return { templateId: entry.templateId, directory: entry.directory };
  });
}

function assetUrl(templateId, documentId, relativePath) {
  return `/template-assets/workflow-psd/${encodeURIComponent(templateId)}/${encodeURIComponent(documentId)}/${relativePath.split('/').map(encodeURIComponent).join('/')}`;
}

async function fileSnapshot(filename) {
  const info = await stat(filename);
  return { byteLength: info.size, mtimeMs: info.mtimeMs, sha256: await sha256File(filename) };
}

async function sha256File(filename) {
  const digest = createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filename);
    stream.on('data', (chunk) => digest.update(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  return `sha256-${digest.digest('hex')}`;
}

function sha256Text(value) { return `sha256-${createHash('sha256').update(value, 'utf8').digest('hex')}`; }
function compareCodePoints(left, right) {
  const first = Array.from(left, (character) => character.codePointAt(0));
  const second = Array.from(right, (character) => character.codePointAt(0));
  for (let index = 0; index < Math.min(first.length, second.length); index += 1) if (first[index] !== second[index]) return first[index] - second[index];
  return first.length - second.length;
}
function contained(root, target) { assertInside(root, target, 'path'); return path.resolve(target); }
function assertInside(root, target, label) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) { if (!relative) return; throw Object.assign(new Error(`${label} escapes its root.`), { code: 'WORKFLOW_PSD_PATH_ESCAPE' }); }
}
async function rejectSymlink(filename) { if ((await lstat(filename)).isSymbolicLink()) fail('WORKFLOW_PSD_SYMLINK_FORBIDDEN'); }
async function exists(filename) { try { await stat(filename); return true; } catch { return false; } }
function safeCode(error) { return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'UNKNOWN'; }
function fail(code) { throw Object.assign(new Error(code), { code }); }

if (process.argv[1] && path.resolve(process.argv[1]) === ownPath) {
  const readOption = (name) => { const index = process.argv.indexOf(name); return index >= 0 ? process.argv[index + 1] : undefined; };
  const templateId = readOption('--template');
  const result = await buildWorkflowPsdAssets({
    templates: DEFAULT_WORKFLOW_PSD_TEMPLATES,
    templateIds: templateId ? [templateId] : undefined,
    outputRoot: readOption('--output'),
  });
  process.stdout.write(`${JSON.stringify({ status: 'passed', outputRoot: result.outputRoot, documents: result.documentCount, layers: result.layerCount, reusedDocuments: result.reusedDocumentCount })}\n`);
}
