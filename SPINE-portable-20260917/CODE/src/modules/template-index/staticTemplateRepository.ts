import { BaseTexture, ALPHA_MODES, SCALE_MODES } from 'pixi.js';
import { loadSpine38, type LoadedSpine38 } from '../spine-runtime';
import { inspectBrowserPng } from '../image-processing/browserPngCodec';
import type { StaticTemplate, StaticTemplateCatalog, StaticRuntimeSet, TemplateAssetFile } from './staticTemplateContracts';
import { restoreAtlasRegion } from './staticTemplatePixels';

export class StaticTemplateError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'StaticTemplateError'; }
}
const fail = (code: string, message: string): never => { throw new StaticTemplateError(code, message); };
const abort = (signal?: AbortSignal) => { if (signal?.aborted) throw new DOMException('模板读取已取消。', 'AbortError'); };
const text = (value: unknown): value is string => typeof value === 'string' && !!value.length && !/[\u0000-\u001f\u007f]/u.test(value);
const relative = (value: unknown): value is string => text(value) && !value.startsWith('/') && !value.includes('\\') && value.split('/').every(part => !!part && part !== '.' && part !== '..');
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
function assetUrl(template: StaticTemplate, path: string): string {
  if (!text(template.templateId) || !text(template.version) || !/^[A-Za-z0-9._-]+$/u.test(template.version) || !relative(path)) fail('invalid-manifest', '模板资源清单中的身份或相对路径无效。');
  return `/template-assets/${encodeURIComponent(template.templateId)}/${template.version}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
function fileFor(template: StaticTemplate, path: string): TemplateAssetFile {
  if (!Array.isArray(template.files)) fail('invalid-manifest', '模板文件清单无效。');
  const matches = template.files.filter(file => file.relativePath === path);
  if (matches.length !== 1) fail('asset-not-declared', '模板资源未在清单中唯一声明。');
  const file = { ...matches[0]! };
  const expected = assetUrl(template, path);
  if (file.url !== expected || new URL(file.url, location.href).origin !== location.origin || !positive(file.byteLength)
    || typeof file.sha256 !== 'string' || !/^sha256-[a-f0-9]{64}$/u.test(file.sha256)) fail('invalid-manifest', '模板资源地址、大小或校验资料无效。');
  return file;
}
function runtimeFor(template: StaticTemplate, id: string): StaticRuntimeSet {
  if (!Array.isArray(template.runtimeSets)) fail('invalid-manifest', '模板运行资源清单无效。');
  const matches = template.runtimeSets.filter(runtime => runtime.runtimeSetId === id);
  if (matches.length !== 1) fail('runtime-unavailable', '所选模板运行资源不存在或不唯一。');
  const runtime = matches[0]!;
  if (runtime.status !== 'ready') fail('runtime-unavailable', '所选模板运行资源不完整，请查看资源状态。');
  return runtime;
}
function validateCatalog(value: unknown): StaticTemplateCatalog {
  const catalog = value as StaticTemplateCatalog;
  if (!catalog || catalog.schemaVersion !== 1 || !Array.isArray(catalog.templates)) fail('invalid-manifest', '模板目录格式无效。');
  const ids = new Set<string>();
  for (const template of catalog.templates) {
    if (!template || !text(template.templateId) || ids.has(template.templateId) || !text(template.templateKey)
      || !['images', 'images2'].includes(template.originalDirectory) || !['ready', 'unavailable'].includes(template.status)
      || !Array.isArray(template.issues) || !template.issues.every(text) || !Array.isArray(template.files) || !Array.isArray(template.runtimeSets)) fail('invalid-manifest', '模板目录身份或资源状态无效。');
    ids.add(template.templateId);
    for (const file of template.files) {
      if (!file || !relative(file.relativePath) || !['skeleton', 'atlas', 'texture', 'original', 'reference', 'unclassified', 'spine', 'psd'].includes(file.kind)
        || (file.width !== null && !positive(file.width)) || (file.height !== null && !positive(file.height))) fail('invalid-manifest', '模板文件资料无效。');
      fileFor(template, file.relativePath);
    }
    const runtimeIds = new Set<string>();
    for (const runtime of template.runtimeSets) {
      if (!runtime || !text(runtime.runtimeSetId) || runtimeIds.has(runtime.runtimeSetId) || !relative(runtime.skeletonPath) || !relative(runtime.atlasPath)
        || !['ready', 'unavailable'].includes(runtime.status) || !Array.isArray(runtime.issues) || !runtime.issues.every(text)
        || !Array.isArray(runtime.pages) || !Array.isArray(runtime.parts) || !Array.isArray(runtime.animations) || !Array.isArray(runtime.skins) || !runtime.skins.every(text)) fail('invalid-manifest', '模板运行资源格式无效。');
      runtimeIds.add(runtime.runtimeSetId);
      const pages = new Set<string>(), parts = new Set<string>();
      for (const page of runtime.pages) {
        if (!page || !relative(page.pageName) || !relative(page.relativePath) || pages.has(page.pageName)) fail('invalid-manifest', '图集页名重复或无效。');
        pages.add(page.pageName);
      }
      for (const part of runtime.parts) {
        if (!part || !text(part.originalPartId) || parts.has(part.originalPartId) || !text(part.regionName)
          || (part.originalRelativePath !== null && !relative(part.originalRelativePath)) || !part.region || !text(part.region.pageName)
          || !Array.isArray(part.attachmentUses)) fail('invalid-manifest', '原件身份或附件资料无效。');
        parts.add(part.originalPartId);
      }
      for (const animation of runtime.animations) if (!animation || !text(animation.name) || !Number.isSafeInteger(animation.durationMicros) || animation.durationMicros < 0) fail('invalid-manifest', '模板动作资料无效。');
    }
  }
  return catalog;
}

/** One template description from elsewhere than the shipped catalogue, checked the same way. */
export function parseStaticTemplate(value: unknown): StaticTemplate {
  return validateCatalog({ schemaVersion: 1, templates: [value] }).templates[0];
}

export async function loadStaticTemplateCatalog(signal?: AbortSignal): Promise<StaticTemplateCatalog> {
  abort(signal);
  const response = await fetch('/template-assets/catalog.json', { signal, redirect: 'error' });
  if (!response.ok) fail('catalog-unavailable', '静态模板目录读取失败，请重新加载。');
  const catalog = validateCatalog(await response.json());
  abort(signal); return catalog;
}

export async function readTemplateAsset(template: StaticTemplate, fileRelativePath: string, signal?: AbortSignal): Promise<Blob> {
  abort(signal);
  const file = fileFor(template, fileRelativePath);
  const response = await fetch(file.url, { signal, redirect: 'error' });
  if (!response.ok) fail('asset-unavailable', `模板资源 ${file.relativePath} 读取失败，请检查资源分发后重试。`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  abort(signal);
  if (bytes.byteLength !== file.byteLength) fail('asset-size-mismatch', '模板资源大小与清单不一致。');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hash = 'sha256-' + Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
  abort(signal);
  if (hash !== file.sha256) fail('asset-hash-mismatch', '模板资源校验失败，已停止读取。');
  return new Blob([bytes.buffer], { type: ['texture', 'original', 'reference', 'unclassified'].includes(file.kind) ? 'image/png' : 'application/octet-stream' });
}

async function textureFromBlob(blob: Blob, signal: AbortSignal): Promise<BaseTexture> {
  abort(signal);
  const url = URL.createObjectURL(blob), img = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      const cancel = () => { img.src = ''; reject(new DOMException('模板读取已取消。', 'AbortError')); };
      const finish = (error?: Error) => { signal.removeEventListener('abort', cancel); img.onload = null; img.onerror = null; error ? reject(error) : resolve(); };
      img.onload = () => finish(); img.onerror = () => finish(new StaticTemplateError('texture-invalid', '模板纹理无法解码。'));
      signal.addEventListener('abort', cancel, { once: true }); img.src = url;
    });
    abort(signal);
    return new BaseTexture(img, { alphaMode: ALPHA_MODES.PMA, scaleMode: SCALE_MODES.LINEAR });
  } finally { URL.revokeObjectURL(url); }
}

/**
 * What a one-click reskin preview plays instead of the template's own files: page textures by page name,
 * and — when the weapon got a new shape — a rewritten skeleton and atlas (whose pages are then all in `pages`).
 */
/** Where a fixed image of a played skeleton goes instead, while it is being adjusted. */
export type FixedImagePlace = { skin: number; slot: number; attachment: string; x: number; y: number; rotation: number; width: number; height: number };
/** Live delta affine `[a, b, tx, d, e, ty]` in `slot.bone` local space applied to a region or mesh attachment while dragging sliders. */
export type SlotLocalTransform = { slot: number; attachment: string; affine: [number, number, number, number, number, number] };
export type RuntimeOverride = { pages: Record<string, Blob>; skeleton?: Uint8Array; atlasText?: string };

export async function loadTemplateRuntime(template: StaticTemplate, runtimeSetId: string, signal?: AbortSignal, override?: RuntimeOverride): Promise<LoadedSpine38> {
  if (override?.atlasText !== undefined) return loadRewrittenRuntime(template, signal, override as RuntimeOverride & { atlasText: string });
  const pageOverrides = override?.pages;
  abort(signal);
  const runtime = structuredClone(runtimeFor(template, runtimeSetId));
  const controller = new AbortController(), owned: BaseTexture[] = [];
  const cancel = () => controller.abort(); signal?.addEventListener('abort', cancel, { once: true });
  let loaded: LoadedSpine38 | undefined;
  try {
    const pages = new Map<string, BaseTexture>();
    if (new Set(runtime.pages.map(page => page.pageName)).size !== runtime.pages.length) fail('invalid-manifest', '图集页名重复。');
    const [[skeleton, atlas]] = await Promise.all([
      Promise.all([readTemplateAsset(template, runtime.skeletonPath, controller.signal), readTemplateAsset(template, runtime.atlasPath, controller.signal)]),
      Promise.all(runtime.pages.map(async page => {
        const blob = pageOverrides?.[page.pageName] ?? await readTemplateAsset(template, page.relativePath, controller.signal);
        const texture = await textureFromBlob(blob, controller.signal);
        if (controller.signal.aborted) { texture.destroy(); abort(controller.signal); }
        owned.push(texture); pages.set(page.pageName, texture);
        const file = fileFor(template, page.relativePath);
        if (texture.width !== file.width || texture.height !== file.height) fail('texture-size-mismatch', '图集纹理尺寸与清单不一致。');
      })),
    ]);
    abort(controller.signal);
    loaded = await loadSpine38({ templateId: template.templateId, skeletonBinary: new Uint8Array(await skeleton.arrayBuffer()), atlasText: await atlas.text(),
      resolveTexture: async pageName => { const texture = pages.get(pageName); if (!texture) return fail('atlas-page-missing', '原图集引用了未声明的纹理页。'); return texture; },
    });
    abort(controller.signal);
    const handle = loaded, dispose = handle.dispose; let disposed = false;
    return { ...handle, dispose: () => { if (disposed) return; disposed = true; dispose(); for (const texture of owned) if (!texture.destroyed) texture.destroy(); } };
  } catch (error) {
    controller.abort(); loaded?.dispose(); for (const texture of owned) if (!texture.destroyed) texture.destroy();
    throw error;
  } finally { signal?.removeEventListener('abort', cancel); }
}

/** A reskin whose weapon got a new shape: its own skeleton, atlas and pages (sizes come from that atlas). */
async function loadRewrittenRuntime(template: StaticTemplate, signal: AbortSignal | undefined, override: RuntimeOverride & { atlasText: string }): Promise<LoadedSpine38> {
  abort(signal);
  const runtime = runtimeFor(template, template.runtimeSets[0].runtimeSetId);
  const controller = new AbortController(), owned: BaseTexture[] = [];
  const cancel = () => controller.abort(); signal?.addEventListener('abort', cancel, { once: true });
  let loaded: LoadedSpine38 | undefined;
  try {
    const skeleton = override.skeleton ?? new Uint8Array(await (await readTemplateAsset(template, runtime.skeletonPath, controller.signal)).arrayBuffer());
    loaded = await loadSpine38({ templateId: template.templateId, skeletonBinary: skeleton, atlasText: override.atlasText,
      resolveTexture: async pageName => {
        const blob = override.pages[pageName];
        if (!blob) return fail('atlas-page-missing', '换皮图集引用了未提供的纹理页。');
        const texture = await textureFromBlob(blob, controller.signal);
        if (controller.signal.aborted) { texture.destroy(); abort(controller.signal); }
        owned.push(texture);
        return texture;
      },
    });
    abort(controller.signal);
    const handle = loaded, dispose = handle.dispose; let disposed = false;
    return { ...handle, dispose: () => { if (disposed) return; disposed = true; dispose(); for (const texture of owned) if (!texture.destroyed) texture.destroy(); } };
  } catch (error) {
    controller.abort(); loaded?.dispose(); for (const texture of owned) if (!texture.destroyed) texture.destroy();
    throw error;
  } finally { signal?.removeEventListener('abort', cancel); }
}

export async function resolveOriginalPart(template: StaticTemplate, runtimeSetId: string, originalPartId: string, signal?: AbortSignal): Promise<{
  blob: Blob; width: number; height: number; source: 'original' | 'atlas-restored';
}> {
  abort(signal);
  const runtime = runtimeFor(template, runtimeSetId);
  const matches = runtime.parts.filter(part => part.originalPartId === originalPartId);
  if (matches.length !== 1) fail('original-unavailable', '所选原件不存在或不唯一。');
  const part = structuredClone(matches[0]!);
  if (part.originalRelativePath !== null) {
    const file = fileFor(template, part.originalRelativePath);
    const blob = await readTemplateAsset(template, part.originalRelativePath, signal);
    // Browsing originals preserves color-profile chunks and exact bytes; it does not create a working PNG.
    const pixels = inspectBrowserPng(new Uint8Array(await blob.arrayBuffer())); abort(signal);
    if (pixels.width !== file.width || pixels.height !== file.height) fail('original-size-mismatch', '原件尺寸与清单不一致。');
    return { blob, width: pixels.width, height: pixels.height, source: 'original' };
  }
  const page = runtime.pages.find(candidate => candidate.pageName === part.region.pageName);
  if (!page) return fail('atlas-page-missing', '还原原件需要的图集页未声明。');
  const blob = await readTemplateAsset(template, page.relativePath, signal);
  const restored = restoreAtlasRegion(new Uint8Array(await blob.arrayBuffer()), part.region);
  abort(signal); return { ...restored, source: 'atlas-restored' };
}
