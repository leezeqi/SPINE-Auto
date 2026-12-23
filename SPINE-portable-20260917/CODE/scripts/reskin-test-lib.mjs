// Shared helpers for the reskin Node smokes: read prebuilt templates straight from
// dist/template-assets (read-only) and decode their PNGs without any canvas.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';

export const codeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const templateAssetRoot = path.join(codeRoot, 'dist', 'template-assets');

let cachedCatalog = null;
export function readDistCatalog() {
  cachedCatalog ??= JSON.parse(fs.readFileSync(path.join(templateAssetRoot, 'catalog.json'), 'utf8'));
  return cachedCatalog;
}

export function listDistTemplateIds() {
  return readDistCatalog().templates.map((template) => template.templateId);
}

export function loadDistTemplate(templateId) {
  const template = readDistCatalog().templates.find((entry) => entry.templateId === templateId);
  if (!template) throw new Error(`template not found in dist: ${templateId}`);
  const base = path.join(templateAssetRoot, template.templateId, template.version);
  const readBytes = (relativePath) => new Uint8Array(fs.readFileSync(path.join(base, ...relativePath.split('/'))));
  const decode = (relativePath, alphaMode) => {
    const decoded = decodeStrictRgbaPng(readBytes(relativePath), { alphaMode });
    return { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) };
  };
  const runtime = template.runtimeSets[0];
  const loadPagePma = () => decode(runtime.pages[0].relativePath, 'associated');
  /** Original part images keyed by region name; null when missing or not matching the region's original size. */
  const loadOriginals = () => {
    const originals = new Map();
    for (const part of runtime.parts) {
      let image = null;
      if (part.originalRelativePath) {
        try {
          const decoded = decode(part.originalRelativePath, 'straight');
          if (decoded.width === part.region.originalWidth && decoded.height === part.region.originalHeight) image = decoded;
        } catch { image = null; }
      }
      originals.set(part.regionName, image);
    }
    return originals;
  };
  return { template, runtime, readBytes, decode, loadPagePma, loadOriginals };
}

export function makeImage(width, height, pixel = () => [0, 0, 0, 0]) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) rgba.set(pixel(x, y), (y * width + x) * 4);
  return { width, height, rgba };
}

export function pixelAt(image, x, y) {
  const index = (y * image.width + x) * 4;
  return Array.from(image.rgba.subarray(index, index + 4));
}

export async function runTests(tests) {
  let failed = 0;
  // ONLY=name,name runs just those.
  const only = process.env.ONLY?.split(',');
  for (const [name, test] of Object.entries(tests)) {
    if (only && !only.includes(name)) continue;
    try { await test(); console.log(`PASS ${name}`); }
    catch (error) { failed += 1; console.log(`FAIL ${name}: ${error?.stack ?? error}`); }
  }
  console.log(failed ? `${failed} test(s) failed` : 'all tests passed');
  if (failed) process.exitCode = 1;
}
