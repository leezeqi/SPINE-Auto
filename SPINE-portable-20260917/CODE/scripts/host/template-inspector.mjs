// Checks an uploaded Spine template and describes it. Runs as its own process (started by templateLibraryHost.mjs):
// a broken or hostile file then costs this process, not the workbench everybody is using.
//   node template-inspector.mjs inspect <draftDir>                  incoming.json → files/export/*, inspected.json
//   node template-inspector.mjs thumb <filesDir> <manifest> <png>   the idle pose as a small picture
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractOriginalPart, selfCheckTemplate } from '../../src/modules/reskin/core/atlasPage.ts';
import { classifyParts } from '../../src/modules/reskin/core/classify.ts';
import { readRect } from '../../src/modules/reskin/core/image.ts';
import { calibrateTemplateDraft } from '../../src/modules/reskin/core/partKinds.ts';
import { attachmentPath } from '../../src/modules/reskin/core/weaponSkeleton.ts';
import { parseAtlasText } from '../../src/modules/reskin/core/atlasWrite.ts';
import { resizeRgba } from '../../src/modules/reskin/core/resample.ts';
import { readSkel, writeSkel } from '../../src/modules/reskin/skel/codec.ts';
import { decodeStrictRgbaPng, encodeStrictRgbaPng } from '../../src/modules/image-processing/pngCodec.ts';
import { parseAtlasPageNames, prepareTemplate } from '../rebuild/build-template-assets.mjs';
import { normalizeImportedImage } from './image-normalizer.mjs';

const codeRoot = path.resolve(import.meta.dirname, '..', '..');
export const SPINE_VERSION = '3.8.75';
export const THUMB_SIDE = 240;
/** What the page can work on (MAX_RGBA_BYTES in browserPngCodec.ts): a larger one could be played but never reskinned. */
const MAX_PAGE_PIXELS = 16_000_000;

class Refused extends Error { constructor(code, detail = '') { super(code); this.code = code; this.detail = String(detail).slice(0, 200); } }
const refuse = (code, detail) => { throw new Refused(code, detail); };

/** A plain file name Windows can store and no path can be made of. */
export const isSafeFileName = (name) => typeof name === 'string' && name.length > 0 && name.length <= 120 && !/[<>:"/\\|?*\u0000-\u001f]/u.test(name) && !/[. ]$/u.test(name)
  && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu.test(name);
const baseName = (value) => value.slice(Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\')) + 1);
const folderOf = (value) => value.slice(0, Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\')) + 1);
const names = (files) => files.map((file) => file.path).join('、');

/** The version a skeleton was exported with; Spine 4 keeps eight bytes of hash where 3.8 has a string. */
function exportedVersion(bytes) {
  const text = Buffer.from(bytes.subarray(0, 64)).toString('latin1');
  return /(?:^|[^\d.])(\d\.\d{1,2}\.\d{1,3})(?!\d)/u.exec(text)?.[1] ?? null;
}

/** Only the chunks a picture needs; others (camera data, colour profiles) can make the browser's decoder refuse it. */
function isPlainPng(bytes) {
  const png = Buffer.from(bytes);
  for (let at = 8; at + 12 <= png.length; at += png.readUInt32BE(at) + 12) if (!['IHDR', 'IDAT', 'IEND'].includes(png.toString('latin1', at + 4, at + 8))) return false;
  return true;
}
/** The atlas picture, and the bytes to keep: as uploaded when the browser can read them, else written out plain. */
function decodePage(bytes) {
  const decode = (png) => { const page = decodeStrictRgbaPng(png, { alphaMode: 'associated', rejectColorInterpretationMetadata: false }); return { width: page.width, height: page.height, rgba: new Uint8Array(page.rgba) }; };
  let page;
  try { page = decode(bytes); if (isPlainPng(bytes)) return { page, bytes }; }
  catch { page = decode(new Uint8Array(normalizeImportedImage(codeRoot, bytes, 'image/png'))); /* a compressed (palette) picture */ }
  return { page, bytes: encodeStrictRgbaPng({ ...page, alphaMode: 'associated' }) };
}
/** Width and height as the file states them, without unpacking anything; null when it is no PNG. */
function statedSize(bytes) {
  const png = Buffer.from(bytes.subarray(0, 24));
  return png.length === 24 && png.toString('latin1', 1, 4) === 'PNG' && png.toString('latin1', 12, 16) === 'IHDR' ? { width: png.readUInt32BE(16), height: png.readUInt32BE(20) } : null;
}

/** Straight-alpha pages have colours brighter than their alpha along the soft edges (4–90 % of them on the shipped atlases); premultiplied ones have none, compressed or not. */
function isPremultiplied(page) {
  let soft = 0, brighter = 0;
  for (let i = 0; i < page.rgba.length; i += 4) {
    const alpha = page.rgba[i + 3];
    if (alpha > 0 && alpha < 255) soft += 1;
    if (Math.max(page.rgba[i], page.rgba[i + 1], page.rgba[i + 2]) > alpha + 2) brighter += 1;
  }
  return brighter <= 50 || brighter <= 0.01 * soft;
}

/** The pictures the skeleton shows that the atlas does not have. */
function missingRegions(doc, regions) {
  const there = new Set(regions), missing = new Set();
  for (const skin of doc.skins) for (const group of skin.slots) for (const { key, attachment } of group.entries) {
    if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') continue;
    const region = attachmentPath(doc, key, attachment);
    if (region && !there.has(region)) missing.add(region);
  }
  return [...missing];
}

/** Two parts sharing part of the picture cannot be redrawn apart; the same rectangle used under two names can. */
function overlapping(parts) {
  const at = parts.map(({ region }) => region);
  for (let i = 0; i < at.length; i += 1) for (let j = i + 1; j < at.length; j += 1) {
    const a = at[i], b = at[j];
    if (a.x >= b.x + b.packedWidth || b.x >= a.x + a.packedWidth || a.y >= b.y + b.packedHeight || b.y >= a.y + a.packedHeight) continue;
    if (a.x !== b.x || a.y !== b.y || a.packedWidth !== b.packedWidth || a.packedHeight !== b.packedHeight) return [a.name, b.name];
  }
  return null;
}

async function inspect(draftDir) {
  const { templateId, files } = JSON.parse(fs.readFileSync(path.join(draftDir, 'incoming.json'), 'utf8'));
  const read = (file) => new Uint8Array(fs.readFileSync(path.join(draftDir, 'incoming', file.file)));
  const ending = (pattern) => files.filter((file) => pattern.test(file.path));

  const skeletons = ending(/\.skel(?:\.bytes)?$/iu);
  if (!skeletons.length) refuse(ending(/\.json$/iu).length ? 'TEMPLATE_SKELETON_JSON' : 'TEMPLATE_SKELETON_MISSING');
  if (skeletons.length > 1) refuse('TEMPLATE_SKELETON_MANY', names(skeletons));
  const atlases = ending(/\.atlas(?:\.txt)?$/iu);
  if (!atlases.length) refuse('TEMPLATE_ATLAS_MISSING');
  if (atlases.length > 1) refuse('TEMPLATE_ATLAS_MANY', names(atlases));

  const [skeletonName, atlasName] = [baseName(skeletons[0].path), baseName(atlases[0].path)], skeleton = read(skeletons[0]);
  if (![skeletonName, atlasName].every(isSafeFileName)) refuse('TEMPLATE_NAME_INVALID', `${skeletonName}、${atlasName}`);
  const version = exportedVersion(skeleton);
  if (version && version !== SPINE_VERSION) refuse('TEMPLATE_VERSION_UNSUPPORTED', version);
  let doc;
  try { doc = readSkel(skeleton); } catch { refuse('TEMPLATE_SKELETON_UNREADABLE'); }
  // What the reskin writes back must be the whole skeleton, not just the parts it understands.
  if (doc.version !== SPINE_VERSION || Buffer.compare(Buffer.from(writeSkel(doc)), Buffer.from(skeleton)) !== 0) refuse('TEMPLATE_SKELETON_UNREADABLE');

  const atlasText = Buffer.from(read(atlases[0])).toString('utf8').replace(/^﻿/u, '').replaceAll('\r\n', '\n');
  let pageNames, regions;
  try { pageNames = parseAtlasPageNames(atlasText); } catch { refuse('TEMPLATE_NAME_INVALID'); }
  try { regions = parseAtlasText(atlasText).pages.flatMap((entry) => entry.regions.map((region) => region.name)); } catch { refuse('TEMPLATE_ATLAS_UNREADABLE'); }
  if (!pageNames.length || !regions.length) refuse('TEMPLATE_ATLAS_UNREADABLE');
  if (pageNames.length > 1) refuse('TEMPLATE_PAGES_MANY', pageNames.length);
  const [pageName] = pageNames;
  if (!isSafeFileName(pageName) || [skeletonName, atlasName].some((name) => name.toLowerCase() === pageName.toLowerCase())) refuse('TEMPLATE_NAME_INVALID', pageName);
  const pages = files.filter((file) => baseName(file.path).toLowerCase() === pageName.toLowerCase());
  // With a whole folder dropped, the picture beside the atlas is the one it means.
  const picture = pages.find((file) => folderOf(file.path) === folderOf(atlases[0].path)) ?? (pages.length === 1 ? pages[0] : null);
  if (!picture) refuse('TEMPLATE_PAGE_MISSING', pageName);
  const stated = statedSize(read(picture));
  if (stated && stated.width * stated.height > MAX_PAGE_PIXELS) refuse('TEMPLATE_PAGE_TOO_LARGE', `${stated.width}×${stated.height}`);
  let decoded;
  try { decoded = decodePage(read(picture)); } catch { refuse('TEMPLATE_PAGE_UNREADABLE', pageName); }
  const twice = regions.find((name, index) => regions.indexOf(name) !== index), missing = missingRegions(doc, regions);
  if (twice) refuse('TEMPLATE_REGION_DUPLICATE', twice);
  if (missing.length) refuse('TEMPLATE_REGION_MISSING', missing.slice(0, 5).join('、'));
  const { page } = decoded, size = /^size:\s*(\d+)\s*,\s*(\d+)/mu.exec(atlasText);
  if (!size || Number(size[1]) !== page.width || Number(size[2]) !== page.height) refuse('TEMPLATE_PAGE_SIZE', `${page.width}×${page.height}`);

  const exportDir = path.join(draftDir, 'files', 'export');
  fs.rmSync(path.join(draftDir, 'files'), { recursive: true, force: true });
  fs.mkdirSync(exportDir, { recursive: true });
  fs.writeFileSync(path.join(exportDir, skeletonName), skeleton);
  fs.writeFileSync(path.join(exportDir, atlasName), atlasText);
  fs.writeFileSync(path.join(exportDir, pageName), decoded.bytes);

  const { template } = await prepareTemplate(draftDir, {
    templateId, templateKey: templateId, directory: 'files', exportPrefix: skeletonName, originalDirectory: 'images', atlasPath: `export/${atlasName}`, skeletonPath: `export/${skeletonName}`,
  });
  const runtime = template.runtimeSets[0];
  if (runtime.status !== 'ready' || !runtime.parts.length) refuse('TEMPLATE_RUNTIME_FAILED');
  const odd = runtime.parts.find(({ region }) => ![0, 2, 4, 6].includes(region.textureRotate) || region.x < 0 || region.y < 0 || region.x + region.packedWidth > page.width || region.y + region.packedHeight > page.height);
  if (odd) refuse('TEMPLATE_ROTATE_UNSUPPORTED', odd.regionName);
  const shared = overlapping(runtime.parts);
  if (shared) refuse('TEMPLATE_REGION_OVERLAP', shared.join('、'));
  if (runtime.skins.some((name) => name !== 'default')) refuse('TEMPLATE_SKINS_MANY', runtime.skins.filter((name) => name !== 'default').slice(0, 5).join('、'));
  if (!runtime.animations.length) refuse('TEMPLATE_NO_ANIMATION');
  if (!isPremultiplied(page)) refuse('TEMPLATE_NOT_PMA');
  const selfCheck = selfCheckTemplate(page, runtime.parts.map(({ region }) => ({ region, original: null })));
  if (!selfCheck.ok) refuse('TEMPLATE_SELF_CHECK_FAILED', selfCheck.failedRegions.slice(0, 5).join('、'));

  runtime.issues = [];
  const calibrated = calibrateTemplateDraft(template, doc);
  // Parts shown with one picture are one kind, also when their names say otherwise.
  const kinds = { ...calibrated.kinds }, firstAt = new Map();
  for (const { regionName, region } of runtime.parts) { const place = `${region.x},${region.y},${region.packedWidth},${region.packedHeight}`; if (firstAt.has(place)) kinds[regionName] = kinds[firstAt.get(place)]; else firstAt.set(place, regionName); }
  return {
    ok: true, template: { ...template, status: 'ready', issues: [] }, selfCheck,
    guess: {
      kinds,
      labels: calibrated.labels,
      idleAnimation: calibrated.idleAnimation,
      idleReferenceTime: calibrated.idleReferenceTime,
      faces: calibrated.faces,
      rigProfile: calibrated.rigProfile,
    },
  };
}

/** The idle pose's first frame without the effects, cut to its outline and at most THUMB_SIDE large, as a straight-alpha PNG. */
export async function renderThumb(filesDir, template, idleAnimation) {
  const { renderIdle } = await import('../reskin-pose-render.mjs');
  const runtime = template.runtimeSets[0], read = (relativePath) => new Uint8Array(fs.readFileSync(path.join(filesDir, ...relativePath.split('/'))));
  const { page } = decodePage(read(runtime.pages[0].relativePath)), images = new Map();
  for (const part of classifyParts(template)) if (part.lane !== 'effect') images.set(part.regionName, extractOriginalPart(page, part.region));
  const { guide } = renderIdle(read(runtime.skeletonPath), images, { animation: idleAnimation });
  let minX = guide.width, minY = guide.height, maxX = -1, maxY = -1;
  for (let y = 0; y < guide.height; y += 1) for (let x = 0; x < guide.width; x += 1) if (guide.rgba[(y * guide.width + x) * 4 + 3] > 8) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  const cut = maxX < 0 ? readRect(guide, 0, 0, 8, 8) : readRect(guide, minX, minY, maxX - minX + 1, maxY - minY + 1), scale = Math.min(1, THUMB_SIDE / Math.max(cut.width, cut.height));
  const small = resizeRgba(cut, Math.max(1, Math.round(cut.width * scale)), Math.max(1, Math.round(cut.height * scale)));
  return encodeStrictRgbaPng({ width: small.width, height: small.height, alphaMode: 'straight', rgba: small.rgba });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'inspect') {
    let result;
    try { result = await inspect(path.resolve(args[0])); }
    catch (error) { result = { ok: false, code: error instanceof Refused ? error.code : 'TEMPLATE_RUNTIME_FAILED', detail: error instanceof Refused ? error.detail : '' }; }
    fs.writeFileSync(path.join(path.resolve(args[0]), 'inspected.json'), `${JSON.stringify(result)}\n`);
  } else if (command === 'thumb') {
    const template = JSON.parse(fs.readFileSync(args[1], 'utf8'));
    fs.writeFileSync(args[2], await renderThumb(path.resolve(args[0]), template, template.custom?.idleAnimation ?? 'idle'));
  } else { process.stderr.write(`unknown command: ${command}\n`); process.exitCode = 2; }
}
