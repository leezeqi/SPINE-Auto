import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { copyFile, lstat, mkdir, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildWorkflowPsdAssets } from '../workflow-psd-assets.mjs';

const codeRoot = path.resolve(import.meta.dirname, '../..');
const projectRoot = path.dirname(codeRoot);
const require = createRequire(path.join(codeRoot, '.toolchain/npm-workspace/package.json'));
const { TextureAtlas } = require('@pixi-spine/base');
const { BaseTexture } = require('@pixi/core');
const { AtlasAttachmentLoader, SkeletonBinary } = require('@pixi-spine/runtime-3.8');

export const TEMPLATE_ASSET_INPUTS = [
  ['205张让', 'enemy_0205', 'images'],
  ['216火攻兵1', 'enemy_0216', 'images'],
  ['217双刀兵', 'enemy_0217', 'images'],
  ['222短刀兵', 'enemy_0222', 'images'],
  ['500魔神张飞', 'enemy_boss_0500', 'images2'],
  ['501魔神诸葛亮', 'enemy_boss_0501', 'images'],
  ['505魔神马超', 'enemy_boss_0505', 'images'],
  ['506魔神张角', 'enemy_boss_0506', 'images'],
  ['6013孙尚香', 'attendant_6013', 'images'],
  ['6014蔡文姬', 'attendant_6014', 'images'],
  ['6018董卓', 'attendant_6018', 'images'],
  ['6019甄姬', 'attendant_6019', 'images'],
  ['6020貂蝉', 'diaochan', 'images'],
  ['6025关羽', 'attendant_6025', 'images'],
  ['6028吕布', 'attendant_6028', 'images'],
  ['主角1', 'war_role_bar', 'images'],
  ['主角2', 'war_role_bar', 'images'],
].map(([templateKey, exportPrefix, originalDirectory]) => ({
  templateId: templateKey,
  templateKey,
  directory: templateKey,
  exportPrefix,
  originalDirectory,
}));

export async function buildTemplateAssets({
  assetRoot = path.join(projectRoot, 'assets/backup'),
  outputRoot = path.join(codeRoot, '.cache/template-assets'),
  templates = TEMPLATE_ASSET_INPUTS,
} = {}) {
  assetRoot = path.resolve(assetRoot);
  outputRoot = path.resolve(outputRoot);
  assertOutputRoot(outputRoot);
  await rejectSymlink(assetRoot);
  await assertNoSymlinkSegments(codeRoot, path.relative(codeRoot, outputRoot).split(path.sep).join('/'));
  await rejectSymlink(outputRoot, true);
  validateDeclarations(templates);
  const catalog = { schemaVersion: 1, templates: [] };
  const prepared = [];
  for (const declaration of templates) prepared.push(await prepareTemplate(assetRoot, declaration));
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });
  for (const item of prepared) {
    const templateOutput = contained(outputRoot, path.join(outputRoot, item.template.templateId, item.template.version));
    await mapLimit(item.sources, 8, async source => {
      const target = contained(templateOutput, path.join(templateOutput, ...source.relativePath.split('/')));
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(source.absolutePath, target);
      const copied = await stat(target);
      if (copied.size !== source.byteLength || await sha256File(target) !== source.sha256) throw new Error('TEMPLATE_ASSET_COPY_MISMATCH');
    });
    catalog.templates.push(item.template);
  }
  const workflowPsd = await buildWorkflowPsdAssets({
    assetRoot,
    outputRoot: path.join(outputRoot, 'workflow-psd'),
    templates,
  });
  await writeFile(path.join(outputRoot, 'catalog.json'), `${JSON.stringify(catalog, null, 2)}\n`);
  return {
    catalog,
    outputRoot,
    catalogSha256: await sha256File(path.join(outputRoot, 'catalog.json')),
    fileCount: prepared.reduce((total, item) => total + item.sources.length, 0),
    byteLength: prepared.flatMap(item => item.sources).reduce((total, source) => total + source.byteLength, 0),
    workflowPsd: {
      documentCount: workflowPsd.documentCount,
      layerCount: workflowPsd.layerCount,
      reusedDocumentCount: workflowPsd.reusedDocumentCount,
    },
  };
}

export function createTemplateAssetMiddleware(assetOutputRoot) {
  const root = path.resolve(assetOutputRoot);
  return async function templateAssetMiddleware(request, response, next) {
    let pathname;
    try { pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname); }
    catch { response.writeHead(400); response.end(); return; }
    if (pathname !== '/template-assets/catalog.json' && !pathname.startsWith('/template-assets/')) { next(); return; }
    if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405); response.end(); return; }
    const relativePath = pathname.slice('/template-assets/'.length);
    if (!safeRelativePath(relativePath)) { response.writeHead(400); response.end(); return; }
    const filename = contained(root, path.join(root, ...relativePath.split('/')));
    let info;
    try { info = await stat(filename); }
    catch { response.writeHead(404); response.end(); return; }
    if (!info.isFile()) { response.writeHead(404); response.end(); return; }
    response.statusCode = 200;
    response.setHeader('Content-Type', contentType(filename));
    response.setHeader('Content-Length', String(info.size));
    response.setHeader('Cache-Control', relativePath === 'catalog.json' ? 'no-cache' : 'public, max-age=31536000, immutable');
    if (request.method === 'HEAD') { response.end(); return; }
    const stream = createReadStream(filename);
    stream.on('error', () => { if (!response.headersSent) response.writeHead(500); response.end(); });
    stream.pipe(response);
  };
}

/** Where a template's atlas and skeleton are: by the shipped templates' naming, or as the declaration says (uploaded ones keep their own names). */
const atlasPathOf = (declaration) => declaration.atlasPath ?? `export/${declaration.exportPrefix}.atlas.txt`;
const skeletonPathOf = (declaration) => declaration.skeletonPath ?? `export/${declaration.exportPrefix}.skel.bytes`;

/** Reads one template's files and describes them: pages, parts, animations, and what is wrong (`issues`). */
export async function prepareTemplate(assetRoot, declaration) {
  const templateRoot = contained(assetRoot, path.join(assetRoot, declaration.directory));
  await assertNoSymlinkSegments(assetRoot, declaration.directory);
  const issues = [];
  const atlasPath = atlasPathOf(declaration);
  const skeletonPath = skeletonPathOf(declaration);
  const candidatePaths = [atlasPath, skeletonPath];
  let atlasText = null;
  try {
    const atlasFile = contained(templateRoot, path.join(templateRoot, ...atlasPath.split('/')));
    await assertNoSymlinkSegments(templateRoot, atlasPath);
    atlasText = await readFile(atlasFile, 'utf8');
  } catch (error) {
    if (error?.message === 'TEMPLATE_ASSET_SYMLINK_FORBIDDEN') throw error;
    issues.push(`ATLAS_MISSING:${atlasPath}`);
  }
  const pageNames = atlasText ? parseAtlasPageNames(atlasText) : [];
  if (atlasText && !pageNames.length) issues.push(`ATLAS_PAGE_DECLARATION_MISSING:${atlasPath}`);
  for (const pageName of pageNames) candidatePaths.push(`export/${pageName}`);

  const originalRoot = contained(templateRoot, path.join(templateRoot, declaration.originalDirectory));
  let originalPaths = [];
  try {
    await assertNoSymlinkSegments(templateRoot, declaration.originalDirectory);
    originalPaths = await walkPngFiles(originalRoot, declaration.originalDirectory);
  }
  catch (error) {
    if (error?.code === 'ENOENT') issues.push(`ORIGINAL_DIRECTORY_MISSING:${declaration.originalDirectory}`);
    else throw error;
  }
  candidatePaths.push(...originalPaths);
  let rootEntries = [];
  try { rootEntries = await readdir(templateRoot, { withFileTypes: true }); }
  catch { issues.push('TEMPLATE_DIRECTORY_MISSING'); }
  for (const entry of rootEntries) {
    if (entry.isSymbolicLink()) throw new Error('TEMPLATE_ASSET_SYMLINK_FORBIDDEN');
    if (entry.isFile() && /\.(spine|psd)$/iu.test(entry.name)) candidatePaths.push(entry.name);
  }
  if (!rootEntries.some(entry => entry.isFile() && /\.spine$/iu.test(entry.name))) issues.push('SPINE_PROJECT_MISSING');
  if (!rootEntries.some(entry => entry.isFile() && /\.psd$/iu.test(entry.name))) issues.push('PSD_MISSING_OPTIONAL');

  const uniquePaths = [...new Set(candidatePaths)].sort(compareCodePoints);
  const sources = [];
  await mapLimit(uniquePaths, 4, async relativePath => {
    const absolutePath = contained(templateRoot, path.join(templateRoot, ...relativePath.split('/')));
    let info;
    try { await assertNoSymlinkSegments(templateRoot, relativePath); info = await lstat(absolutePath); }
    catch (error) {
      if (error?.message === 'TEMPLATE_ASSET_SYMLINK_FORBIDDEN') throw error;
      issues.push(`DECLARED_FILE_MISSING:${relativePath}`);
      return;
    }
    if (info.isSymbolicLink()) throw new Error('TEMPLATE_ASSET_SYMLINK_FORBIDDEN');
    if (!info.isFile()) { issues.push(`DECLARED_FILE_NOT_REGULAR:${relativePath}`); return; }
    let dimensions = { width: null, height: null };
    if (/\.png$/iu.test(relativePath)) {
      try { dimensions = await pngDimensions(absolutePath); }
      catch { issues.push(`PNG_HEADER_INVALID:${relativePath}`); return; }
    }
    sources.push({ relativePath, absolutePath, byteLength: info.size, sha256: await sha256File(absolutePath), ...dimensions });
  });
  sources.sort((left, right) => compareCodePoints(left.relativePath, right.relativePath));
  const declarationFingerprint = {
    templateId: declaration.templateId,
    templateKey: declaration.templateKey,
    directory: declaration.directory,
    exportPrefix: declaration.exportPrefix,
    originalDirectory: declaration.originalDirectory,
    files: sources.map(source => ({ relativePath: source.relativePath, byteLength: source.byteLength, sha256: source.sha256 })),
  };
  const version = sha256Bytes(Buffer.from(JSON.stringify(declarationFingerprint)));
  const originalKeys = new Map(sources
    .filter(source => source.relativePath.startsWith(`${declaration.originalDirectory}/`) && source.relativePath.toLowerCase().endsWith('.png'))
    .map(source => [source.relativePath.slice(declaration.originalDirectory.length + 1, -4), source.relativePath]));
  const parsed = await parseRuntime(templateRoot, declaration, version, atlasPath, skeletonPath, pageNames, issues);
  const regionNames = new Set(parsed.regions.map(region => region.name));
  const files = sources.map(source => ({
    relativePath: source.relativePath,
    url: assetUrl(declaration.templateId, version, source.relativePath),
    sha256: source.sha256,
    byteLength: source.byteLength,
    kind: fileKind(source.relativePath, declaration, regionNames),
    width: source.width,
    height: source.height,
  }));
  const runtimeSetId = `runtime-set-${sha256Bytes(Buffer.from(`${declaration.templateId}\0${version}\0${declaration.exportPrefix}`)).slice(7, 31)}`;
  const attachmentUses = parsed.attachmentUses.map(use => ({
    ...use,
    attachmentUseId: `attachment-use-${sha256Bytes(Buffer.from(`${runtimeSetId}\0${use.skinName}\0${use.slotIndex}\0${use.attachmentName}`)).slice(7, 31)}`,
  }));
  const usesByRegion = new Map();
  for (const use of attachmentUses) {
    const list = usesByRegion.get(use.regionName) ?? [];
    list.push({ attachmentUseId: use.attachmentUseId, skinName: use.skinName, slotIndex: use.slotIndex, slotName: use.slotName, attachmentName: use.attachmentName, attachmentPath: use.attachmentPath, kind: use.kind, blendMode: use.blendMode, drawOrder: use.drawOrder });
    usesByRegion.set(use.regionName, list);
  }
  const parts = parsed.regions.map(region => ({
    originalPartId: `original-part-${sha256Bytes(Buffer.from(`${runtimeSetId}\0${region.name}`)).slice(7, 31)}`,
    regionName: region.name,
    originalRelativePath: originalKeys.get(region.name) ?? null,
    region: region.region,
    attachmentUses: (usesByRegion.get(region.name) ?? []).sort((left, right) => compareCodePoints(left.attachmentUseId, right.attachmentUseId)),
  })).sort((left, right) => compareCodePoints(left.regionName, right.regionName));
  const runtimeIssues = [...new Set(parsed.issues)].sort(compareCodePoints);
  const runtimeSet = {
    runtimeSetId,
    skeletonPath,
    atlasPath,
    pages: pageNames.map(pageName => ({ pageName, relativePath: `export/${pageName}` })),
    parts,
    animations: parsed.animations,
    skins: parsed.skins,
    status: parsed.ready ? 'ready' : 'unavailable',
    issues: runtimeIssues,
  };
  const templateIssues = [...new Set([...issues, ...runtimeIssues])].sort(compareCodePoints);
  const hasRequiredIssue = templateIssues.some(issue => issue !== 'PSD_MISSING_OPTIONAL');
  return {
    sources,
    template: {
      templateId: declaration.templateId,
      templateKey: declaration.templateKey,
      version,
      originalDirectory: declaration.originalDirectory,
      files,
      runtimeSets: [runtimeSet],
      status: parsed.ready && originalPaths.length && !hasRequiredIssue ? 'ready' : 'unavailable',
      issues: templateIssues,
    },
  };
}

async function parseRuntime(templateRoot, declaration, version, atlasPath, skeletonPath, pageNames, templateIssues) {
  const issues = [];
  const atlasFile = contained(templateRoot, path.join(templateRoot, ...atlasPath.split('/')));
  const skeletonFile = contained(templateRoot, path.join(templateRoot, ...skeletonPath.split('/')));
  const missingPages = pageNames.filter(pageName => templateIssues.includes(`DECLARED_FILE_MISSING:export/${pageName}`));
  const invalidPages = pageNames.filter(pageName => templateIssues.includes(`DECLARED_FILE_NOT_REGULAR:export/${pageName}`) || templateIssues.includes(`PNG_HEADER_INVALID:export/${pageName}`));
  const runtimeFilesInvalid = [atlasPath, skeletonPath].some(relativePath => templateIssues.includes(`DECLARED_FILE_NOT_REGULAR:${relativePath}`) || templateIssues.includes(`PNG_HEADER_INVALID:${relativePath}`));
  if (templateIssues.some(issue => issue.startsWith('ATLAS_') || issue === `DECLARED_FILE_MISSING:${atlasPath}` || issue === `DECLARED_FILE_MISSING:${skeletonPath}`) || missingPages.length || invalidPages.length || runtimeFilesInvalid) {
    return {
      ready: false,
      issues: [
        ...missingPages.map(pageName => `ATLAS_PAGE_MISSING:export/${pageName}`),
        ...invalidPages.map(pageName => `ATLAS_PAGE_INVALID:export/${pageName}`),
        ...(missingPages.length || invalidPages.length ? [] : [runtimeFilesInvalid ? 'RUNTIME_FILES_INVALID' : 'RUNTIME_FILES_MISSING']),
      ],
      regions: [],
      attachmentUses: [],
      animations: [],
      skins: [],
    };
  }
  let atlas;
  try {
    atlas = new TextureAtlas(await readFile(atlasFile, 'utf8'), (pageName, callback) => {
      if (!pageNames.includes(pageName)) throw new Error('ATLAS_PAGE_UNDECLARED');
      const pagePath = contained(templateRoot, path.join(templateRoot, 'export', ...pageName.split('/')));
      const bytes = readFileSync(pagePath);
      const size = pngDimensionsBytes(bytes);
      callback(new BaseTexture(null, { width: size.width, height: size.height }));
    });
    const previous = console.error;
    let data;
    try {
      console.error = () => {};
      data = new SkeletonBinary(new AtlasAttachmentLoader(atlas)).readSkeletonData(new Uint8Array(await readFile(skeletonFile)));
    } finally { console.error = previous; }
    const attachmentUses = [];
    for (const skin of data.skins) for (let slotIndex = 0; slotIndex < skin.attachments.length; slotIndex += 1) {
      for (const [attachmentName, attachment] of Object.entries(skin.attachments[slotIndex] ?? {})) {
        const kind = attachment.constructor?.name ?? String(attachment.type ?? 'unknown');
        if (!attachment.region && kind !== 'RegionAttachment' && kind !== 'MeshAttachment') continue;
        const regionName = attachment.region?.name ?? attachment.path ?? attachmentName;
        attachmentUses.push({
          skinName: skin.name,
          slotIndex,
          slotName: data.slots[slotIndex]?.name ?? `slot-${slotIndex}`,
          attachmentName,
          attachmentPath: attachment.path ?? attachmentName,
          kind,
          blendMode: blendMode(data.slots[slotIndex]?.blendMode),
          drawOrder: slotIndex,
          regionName,
        });
      }
    }
    const regions = atlas.regions.map(region => ({
      name: region.name,
      region: {
        name: region.name,
        pageName: region.page.name,
        x: region.texture.frame.x,
        y: region.texture.frame.y,
        packedWidth: region.texture.frame.width,
        packedHeight: region.texture.frame.height,
        width: region.width,
        height: region.height,
        originalWidth: region.originalWidth,
        originalHeight: region.originalHeight,
        offsetX: region.offsetX,
        offsetY: region.offsetY,
        textureRotate: region.texture.rotate,
      },
    })).sort((left, right) => compareCodePoints(left.name, right.name));
    const regionSet = new Set(regions.map(region => region.name));
    for (const use of attachmentUses) if (!regionSet.has(use.regionName)) issues.push(`ATTACHMENT_REGION_MISSING:${use.regionName}`);
    for (const pageName of pageNames) if (!atlas.pages.some(page => page.name === pageName)) issues.push(`ATLAS_PAGE_NOT_PARSED:${pageName}`);
    return {
      ready: issues.length === 0,
      issues,
      regions,
      attachmentUses,
      animations: data.animations.map(animation => ({ name: animation.name, durationMicros: Math.round(animation.duration * 1_000_000) })).sort((left, right) => compareCodePoints(left.name, right.name)),
      skins: data.skins.map(skin => skin.name).sort(compareCodePoints),
      declarationVersion: version,
      exportPrefix: declaration.exportPrefix,
    };
  } catch {
    return { ready: false, issues: ['RUNTIME_PARSE_FAILED'], regions: [], attachmentUses: [], animations: [], skins: [] };
  } finally { atlas?.dispose(); }
}

async function walkPngFiles(root, rootName, relative = '') {
  const directory = relative ? contained(root, path.join(root, ...relative.split('/'))) : root;
  const entries = await readdir(directory, { withFileTypes: true });
  const result = [];
  for (const entry of entries.sort((left, right) => compareCodePoints(left.name, right.name))) {
    if (entry.isSymbolicLink()) throw new Error('TEMPLATE_ASSET_SYMLINK_FORBIDDEN');
    const next = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) result.push(...await walkPngFiles(root, rootName, next));
    else if (entry.isFile() && /\.png$/iu.test(entry.name)) result.push(`${rootName}/${next}`);
  }
  return result;
}

function fileKind(relativePath, declaration, regionNames) {
  if (relativePath === skeletonPathOf(declaration)) return 'skeleton';
  if (relativePath === atlasPathOf(declaration)) return 'atlas';
  if (relativePath.startsWith('export/') && relativePath.toLowerCase().endsWith('.png')) return 'texture';
  if (relativePath.toLowerCase().endsWith('.spine')) return 'spine';
  if (relativePath.toLowerCase().endsWith('.psd')) return 'psd';
  if (relativePath === 'images/夏侯渊切片.png' && declaration.templateId === '216火攻兵1') return 'reference';
  if (relativePath.startsWith(`${declaration.originalDirectory}/`) && relativePath.toLowerCase().endsWith('.png')) {
    const key = relativePath.slice(declaration.originalDirectory.length + 1, -4);
    return regionNames.has(key) ? 'original' : 'unclassified';
  }
  return 'unclassified';
}

export function parseAtlasPageNames(text) {
  const lines = text.replaceAll('\r', '').split('\n');
  const pages = [];
  for (let index = 0; index < lines.length; index += 1) {
    const name = lines[index];
    if (!name || /^\s/u.test(name)) continue;
    let next = index + 1;
    while (next < lines.length && !lines[next]) next += 1;
    if (lines[next]?.startsWith('size:')) {
      if (!safeRelativePath(name)) throw new Error('ATLAS_PAGE_PATH_INVALID');
      pages.push(name);
    }
  }
  return [...new Set(pages)];
}

function blendMode(value) {
  if (value === 0 || value === 'normal') return 'normal';
  if (value === 1 || value === 'additive') return 'additive';
  if (value === 2 || value === 'multiply') return 'multiply';
  if (value === 3 || value === 'screen') return 'screen';
  return null;
}

function assetUrl(templateId, version, relativePath) {
  return `/template-assets/${encodeURIComponent(templateId)}/${version}/${relativePath.split('/').map(encodeURIComponent).join('/')}`;
}

async function pngDimensions(filename) {
  const handle = await open(filename, 'r');
  try {
    const header = Buffer.alloc(24);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return pngDimensionsBytes(header.subarray(0, bytesRead));
  } finally { await handle.close(); }
}
function pngDimensionsBytes(bytes) {
  if (bytes.length < 24 || Buffer.from(bytes.subarray(0, 8)).toString('hex') !== '89504e470d0a1a0a' || Buffer.from(bytes.subarray(12, 16)).toString('ascii') !== 'IHDR') throw new Error('PNG_HEADER_INVALID');
  return { width: Buffer.from(bytes).readUInt32BE(16), height: Buffer.from(bytes).readUInt32BE(20) };
}

async function sha256File(filename) {
  const digest = createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filename);
    stream.on('data', chunk => digest.update(chunk)); stream.on('end', resolve); stream.on('error', reject);
  });
  return `sha256-${digest.digest('hex')}`;
}
function sha256Bytes(bytes) { return `sha256-${createHash('sha256').update(bytes).digest('hex')}`; }
function compareCodePoints(left, right) {
  const a = Array.from(left, char => char.codePointAt(0)); const b = Array.from(right, char => char.codePointAt(0));
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return a.length - b.length;
}
function safeRelativePath(value) { return typeof value === 'string' && value && !value.includes('\\') && !value.includes('\0') && !value.startsWith('/') && !/^[A-Za-z]:/u.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..'); }
function contained(root, target) { const relative = path.relative(path.resolve(root), path.resolve(target)); if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) { if (!relative) return path.resolve(target); throw new Error('TEMPLATE_ASSET_PATH_ESCAPE'); } return path.resolve(target); }
function assertOutputRoot(outputRoot) {
  const relative = path.relative(codeRoot, outputRoot);
  if (path.basename(outputRoot) !== 'template-assets' || !relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('TEMPLATE_ASSET_OUTPUT_ROOT_INVALID');
}
async function rejectSymlink(filename, allowMissing = false) {
  try { if ((await lstat(filename)).isSymbolicLink()) throw new Error('TEMPLATE_ASSET_SYMLINK_FORBIDDEN'); }
  catch (error) { if (allowMissing && error?.code === 'ENOENT') return; throw error; }
}
async function assertNoSymlinkSegments(root, relativePath) {
  let current = path.resolve(root);
  for (const segment of relativePath.split('/')) {
    current = contained(root, path.join(current, segment));
    try { await rejectSymlink(current); }
    catch (error) { if (error?.code === 'ENOENT') return; throw error; }
  }
}
function validateDeclarations(templates) {
  if (!Array.isArray(templates) || !templates.length) throw new Error('TEMPLATE_ASSET_DECLARATIONS_INVALID');
  const ids = new Set();
  for (const item of templates) {
    if (!item || ![item.templateId, item.templateKey, item.directory, item.exportPrefix, item.originalDirectory].every(value => typeof value === 'string' && value && !/[\\/\0]/u.test(value))) throw new Error('TEMPLATE_ASSET_DECLARATION_INVALID');
    if (!['images', 'images2'].includes(item.originalDirectory) || ids.has(item.templateId)) throw new Error('TEMPLATE_ASSET_DECLARATION_INVALID');
    ids.add(item.templateId);
  }
}
async function mapLimit(items, limit, action) {
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) { const index = cursor; cursor += 1; await action(items[index], index); }
  }));
}
function contentType(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.txt') || lower.endsWith('.atlas')) return 'text/plain; charset=utf-8';
  if (lower.endsWith('.png')) return 'image/png';
  return 'application/octet-stream';
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const outputIndex = process.argv.indexOf('--output');
  const assetIndex = process.argv.indexOf('--asset-root');
  const result = await buildTemplateAssets({
    outputRoot: outputIndex >= 0 ? process.argv[outputIndex + 1] : undefined,
    assetRoot: assetIndex >= 0 ? process.argv[assetIndex + 1] : undefined,
  });
  process.stdout.write(`${JSON.stringify({ status: 'passed', outputRoot: result.outputRoot, templates: result.catalog.templates.length, files: result.fileCount, byteLength: result.byteLength, catalogSha256: result.catalogSha256 })}\n`);
}
