// Reads a prebuilt template (served from /template-assets) into the pixels the reskin core needs.
import { decodeBrowserRgbaPng } from '../image-processing/browserPngCodec';
import type { StaticTemplate } from '../template-index/staticTemplateContracts';
import { readTemplateAsset } from '../template-index/staticTemplateRepository';
import { classifyParts } from './core/classify.ts';
import type { RgbaImage } from './core/contracts.ts';

// Colour-profile chunks only change how a viewer would colour-manage the picture; Spine and
// the reskin write-back use the raw samples, so they can be dropped before strict decoding.
const COLOR_PROFILE_CHUNKS = new Set(['cHRM', 'gAMA', 'iCCP', 'sRGB', 'cICP', 'mDCv', 'cLLi']);

function stripColorProfileChunks(bytes: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset), end = offset + 12 + length;
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (!COLOR_PROFILE_CHUNKS.has(type)) kept.push(bytes.subarray(offset, end));
    offset = end;
  }
  const out = new Uint8Array(kept.reduce((sum, part) => sum + part.length, 0));
  let position = 0;
  for (const part of kept) { out.set(part, position); position += part.length; }
  return out;
}

export function decodePng(bytes: Uint8Array): RgbaImage {
  let decoded;
  try { decoded = decodeBrowserRgbaPng(bytes); }
  catch (error) {
    if ((error as { code?: string })?.code !== 'png-normalization-required') throw error;
    decoded = decodeBrowserRgbaPng(stripColorProfileChunks(bytes));
  }
  return { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba.buffer, decoded.rgba.byteOffset, decoded.rgba.byteLength) };
}

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const baseName = (relativePath: string) => relativePath.slice(relativePath.lastIndexOf('/') + 1);

export type LoadedReskinTemplate = {
  pagePma: RgbaImage;
  /** Originals of the parts that will be redrawn; null when the template has no usable file. */
  originals: Map<string, RgbaImage | null>;
  pageName: string;
  skeletonName: string;
  skeletonBytes: Uint8Array;
  atlasName: string;
  atlasText: string;
};

/** Only the files that go into the download, without decoding any image. */
export async function loadTemplateSpineFiles(template: StaticTemplate, signal?: AbortSignal) {
  const runtime = template.runtimeSets[0];
  const [skeletonBlob, atlasBlob] = await Promise.all([readTemplateAsset(template, runtime.skeletonPath, signal), readTemplateAsset(template, runtime.atlasPath, signal)]);
  return {
    skeletonName: baseName(runtime.skeletonPath), skeletonBytes: await bytesOf(skeletonBlob),
    atlasName: baseName(runtime.atlasPath), atlasText: await atlasBlob.text(), pageName: runtime.pages[0].pageName,
  };
}

export async function loadTemplateForReskin(template: StaticTemplate, signal?: AbortSignal): Promise<LoadedReskinTemplate> {
  const runtime = template.runtimeSets[0];
  if (runtime.pages.length !== 1) throw new Error('RESKIN_MULTI_PAGE_UNSUPPORTED');
  const [pageBlob, skeletonBlob, atlasBlob] = await Promise.all([
    readTemplateAsset(template, runtime.pages[0].relativePath, signal),
    readTemplateAsset(template, runtime.skeletonPath, signal),
    readTemplateAsset(template, runtime.atlasPath, signal),
  ]);
  const originals = new Map<string, RgbaImage | null>();
  const redrawn = classifyParts(template).filter((part) => part.lane === 'character' || part.lane === 'weapon');
  await Promise.all(redrawn.map(async (part) => {
    if (!part.originalRelativePath) { originals.set(part.regionName, null); return; }
    const image = decodePng(await bytesOf(await readTemplateAsset(template, part.originalRelativePath, signal)));
    originals.set(part.regionName, image.width === part.region.originalWidth && image.height === part.region.originalHeight ? image : null);
  }));
  return {
    pagePma: decodePng(await bytesOf(pageBlob)),
    originals,
    pageName: runtime.pages[0].pageName,
    skeletonName: baseName(runtime.skeletonPath),
    skeletonBytes: await bytesOf(skeletonBlob),
    atlasName: baseName(runtime.atlasPath),
    atlasText: await atlasBlob.text(),
  };
}
