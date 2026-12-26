import { encodeBrowserRgbaPng } from '../../image-processing/browserPngCodec';
import { workflowBlobHash } from '../../workflow-generation';
import { extractOriginalPart, parseAtlasRegionRotate } from '../core/atlasPage.ts';
import { parseAtlasText } from '../core/atlasWrite.ts';
import { presetOf } from '../core/classify.ts';
import type { ReskinRunRecord, RgbaImage } from '../core/contracts.ts';
import {
  runDifferentialReskinQa,
  type PixiSpine38MinimalRuntime,
} from '../core/differentialQa.ts';
import { extractExplodedSheet } from '../core/freePart.ts';
import { GROWTH_LIMIT } from '../core/growth.ts';
import { isNeutralStudioBackground } from '../core/neuralMatting.ts';
import { resizeRgba } from '../core/resample.ts';
import { ORIGINAL_VERSION, isLegacyRun } from '../core/revisions.ts';
import { SHARP_SCALE } from '../core/sharpOutput.ts';
import { prepareCrossStructurePoseStage } from '../crossStructurePipeline';
import { buildBatchReskinZip, buildReskinZipFiles, sanitizeFileSegment, zipReskinFiles } from '../package';
import {
  buildCleanSingleSkinEditorBundle, buildSpineProjectHelperFiles, SPINE_PROJECT_DIR, spineProjectBaseName,
  type PoseReferenceOverlayInput,
} from '../spineBundle';
import { blobKey, getBlob, getRun, listBlobKeys } from '../storage';
import { readSkel } from '../skel/codec.ts';
import { decodePng, loadTemplateForReskin, loadTemplateSpineFiles } from '../templateFiles';
import { findRunTemplate } from '../templateLibrary';
import { outputOf } from './outputBuilder.ts';
import {
  applyPoseGuard, isAutoSuppressedHeadExtra, placedHead, placedHeadAtScale, poseReferenceContextOf,
  softClampRegionsOf, uploadDetail, versionImage, versionInCurrentBox,
} from './partAssembly.ts';
import { headExtraRegionsForRecord, preparedForRecord } from './rigPrep.ts';
import {
  bytesOf, decodeResult, isDualDomainWaveActive, persistRun, pngBlob, poseBlob, regionsOf,
} from './state.ts';
import { loadPoseMasterMatted } from './transport.ts';
import { GUIDE_SIZE } from './types.ts';

type LoadedPixiSpineQaRuntime = {
  runtime: PixiSpine38MinimalRuntime | null;
  settings: { yDown?: boolean } | null;
};

let cachedPixiSpineQaPromise: Promise<LoadedPixiSpineQaRuntime> | null = null;

function isPixiSpine38MinimalRuntime(mod: unknown): mod is PixiSpine38MinimalRuntime {
  return Boolean(
    mod
    && typeof mod === 'object'
    && typeof (mod as PixiSpine38MinimalRuntime).SkeletonBinary === 'function'
    && typeof (mod as PixiSpine38MinimalRuntime).Skeleton === 'function',
  );
}

/**
 * Resolves `@pixi-spine/runtime-3.8` (`@pixi-spine/all-3.8` in Vite/browser, or `.toolchain` ESM in headless Node 24)
 * without static bare specifiers that would break Node smoke hooks, and exposes `@pixi-spine/base` `settings` so
 * `settings.yDown` can be temporarily set to `false` (Spine Y-up) while `runDifferentialReskinQa` evaluates.
 */
async function loadPixiSpineRuntimeForQa(): Promise<LoadedPixiSpineQaRuntime> {
  const injected = (globalThis as { __RESKIN_PIXI_SPINE_38__?: PixiSpine38MinimalRuntime | null }).__RESKIN_PIXI_SPINE_38__;
  if (injected && isPixiSpine38MinimalRuntime(injected)) {
    return {
      runtime: injected,
      settings: (injected as unknown as { settings?: { yDown?: boolean } }).settings ?? null,
    };
  }
  if (!cachedPixiSpineQaPromise) {
    cachedPixiSpineQaPromise = (async (): Promise<LoadedPixiSpineQaRuntime> => {
      (globalThis as Record<string, unknown>).self ??= globalThis;
      try {
        const allMod = await import('@pixi-spine/all-3.8');
        if (isPixiSpine38MinimalRuntime(allMod)) {
          return {
            runtime: allMod as unknown as PixiSpine38MinimalRuntime,
            settings: (allMod as unknown as { settings?: { yDown?: boolean } }).settings ?? null,
          };
        }
      } catch {
        // Headless Node 24 fallback without Vite module aliases
      }
      try {
        const rtUrl = new URL(
          '../../../../.toolchain/npm-workspace/node_modules/@pixi-spine/runtime-3.8/lib/index.mjs',
          import.meta.url,
        ).href;
        const baseUrl = new URL(
          '../../../../.toolchain/npm-workspace/node_modules/@pixi-spine/base/lib/index.mjs',
          import.meta.url,
        ).href;
        const [rtMod, baseMod] = await Promise.all([
          import(/* @vite-ignore */ rtUrl),
          import(/* @vite-ignore */ baseUrl),
        ]);
        if (isPixiSpine38MinimalRuntime(rtMod)) {
          return {
            runtime: rtMod,
            settings: (baseMod as { settings?: { yDown?: boolean } }).settings ?? null,
          };
        }
      } catch {
        // Pixi cross-check remains optional only if neither bundle nor toolchain is reachable
      }
      return { runtime: null, settings: null };
    })();
  }
  return cachedPixiSpineQaPromise;
}

function executeDifferentialQaWithPixi(
  pixiQa: LoadedPixiSpineQaRuntime,
  input: Parameters<typeof runDifferentialReskinQa>[0],
) {
  const prevYDown = pixiQa.settings ? pixiQa.settings.yDown : undefined;
  if (pixiQa.settings) pixiQa.settings.yDown = false;
  try {
    return runDifferentialReskinQa({
      ...input,
      ...(pixiQa.runtime ? { pixiSpineRuntime: pixiQa.runtime } : {}),
    });
  } finally {
    if (pixiQa.settings && prevYDown !== undefined) {
      pixiQa.settings.yDown = prevYDown;
    }
  }
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + chunk)));
  }
  return btoa(binary);
}

export function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function unpackStraightRegionsFromAtlasPages(
  atlasText: string,
  pages: ReadonlyArray<{ name: string; png: Uint8Array }>,
): Map<string, RgbaImage> {
  const out = new Map<string, RgbaImage>();
  let atlasDoc;
  try {
    atlasDoc = parseAtlasText(atlasText);
  } catch {
    return out;
  }
  const pageByName = new Map<string, RgbaImage>();
  for (const p of pages) {
    try {
      pageByName.set(p.name, decodePng(p.png));
    } catch {
      // Corrupt PNG pages are handled by downstream QA checks.
    }
  }
  const fallbackPage = pageByName.size === 1 ? [...pageByName.values()][0] : undefined;
  for (const page of atlasDoc.pages) {
    const pageImg = pageByName.get(page.name) ?? fallbackPage;
    if (!pageImg) continue;
    for (const region of page.regions) {
      const nums = (key: string) => (
        region.lines.find((l) => l.trimStart().startsWith(`${key}:`))?.split(':')[1]?.split(',').map((v) => Number(v.trim())) ?? []
      );
      const [width, height] = nums('size');
      const [origW, origH] = nums('orig');
      const [offX, offY] = nums('offset');
      const w = Number.isFinite(width) && width > 0 ? width : region.packedWidth;
      const h = Number.isFinite(height) && height > 0 ? height : region.packedHeight;
      try {
        out.set(region.name, extractOriginalPart(pageImg, {
          name: region.name,
          pageName: page.name,
          x: region.x,
          y: region.y,
          packedWidth: region.packedWidth,
          packedHeight: region.packedHeight,
          width: w,
          height: h,
          originalWidth: Number.isFinite(origW) && origW > 0 ? origW : w,
          originalHeight: Number.isFinite(origH) && origH > 0 ? origH : h,
          offsetX: Number.isFinite(offX) ? offX : 0,
          offsetY: Number.isFinite(offY) ? offY : 0,
          textureRotate: parseAtlasRegionRotate(region.lines),
        }));
      } catch {
        // Out-of-bounds atlas slice left unset for QA detection.
      }
    }
  }
  return out;
}

/** Asks the local workbench host to generate `<baseName>.spine` via Spine CLI if installed (passing unpacked `images/*.png`). Returns null gracefully otherwise. */
export async function tryBuildSpineProjectOnHost(
  baseName: string,
  skelBytes: Uint8Array,
  images: ReadonlyArray<{ regionName: string; png: Uint8Array }>,
): Promise<{ fileName: string; bytes: Uint8Array } | null> {
  if (typeof fetch !== 'function') return null;
  try {
    const statusResponse = await fetch('/api/spine-project/status', { cache: 'no-store', credentials: 'same-origin' });
    if (!statusResponse.ok) return null;
    if (!statusResponse.headers.get('content-type')?.includes('application/json')) return null;
    const status = await statusResponse.json() as { available?: boolean };
    if (!status?.available) return null;

    const buildResponse = await fetch('/api/spine-project/build', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseName,
        skelBase64: uint8ToBase64(skelBytes),
        images: images.map((item) => ({ regionName: item.regionName, pngBase64: uint8ToBase64(item.png) })),
      }),
    });
    if (!buildResponse.ok) return null;
    const built = await buildResponse.json() as { ok?: boolean; fileName?: string; spineBase64?: string };
    if (!built?.ok || typeof built.fileName !== 'string' || typeof built.spineBase64 !== 'string') return null;
    return { fileName: built.fileName, bytes: base64ToUint8(built.spineBase64) };
  } catch {
    return null;
  }
}

export async function buildSpineEditorExtras(input: {
  skeletonName: string;
  skeletonBytes: Uint8Array;
  atlasText: string;
  pages: Array<{ name: string; png: Uint8Array }>;
  outputScale: 1 | 2;
  directStraightParts?: ReadonlyMap<string, RgbaImage>;
  hiddenRegions?: ReadonlySet<string>;
  poseReference?: PoseReferenceOverlayInput | null;
}) {
  const baseName = spineProjectBaseName(input.skeletonName);
  const spineFileName = `${baseName}.spine`;
  const decodedPages = input.pages.map((entry) => ({ name: entry.name, image: decodePng(entry.png) }));
  const cleanBundle = buildCleanSingleSkinEditorBundle({
    skeletonBytes: input.skeletonBytes,
    atlasText: input.atlasText,
    pagesPma: decodedPages,
    outputScale: input.outputScale,
    directStraightParts: input.directStraightParts,
    hiddenRegions: input.hiddenRegions,
    poseReference: input.poseReference,
  });
  const editorSkelBytes = cleanBundle.editorSkelBytes;
  const isBytesSuffix = /\.skel\.bytes$/iu.test(input.skeletonName);
  const editorSkelChanged = !bytesEqual(editorSkelBytes, input.skeletonBytes);
  const editorSkel = isBytesSuffix
    ? { path: `${baseName}.skel`, bytes: editorSkelBytes }
    : editorSkelChanged
      ? { path: `${SPINE_PROJECT_DIR}/${baseName}.skel`, bytes: editorSkelBytes }
      : undefined;
  const editorSkelPath = editorSkel ? editorSkel.path : input.skeletonName;

  const images = cleanBundle.images.map(({ regionName, image }) => ({ regionName, png: encodeBrowserRgbaPng(image) }));
  const spineProject = await tryBuildSpineProjectOnHost(baseName, editorSkelBytes, images);
  const spineLauncher = buildSpineProjectHelperFiles({ baseName, editorSkelPath, spineFileName });
  return { images, ...(editorSkel ? { editorSkel } : {}), ...(spineProject ? { spineProject } : {}), spineLauncher };
}

export function isRunExportable(record: ReskinRunRecord | null | undefined): boolean {
  return Boolean(record && (record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'))));
}

export function reskinExportBaseName(record: Pick<ReskinRunRecord, 'templateId' | 'templateName' | 'skinName' | 'createdAt'>): string {
  const tpl = sanitizeFileSegment(record.templateName ?? record.templateId, 'spine');
  const skin = record.skinName ? `-${sanitizeFileSegment(record.skinName)}` : '';
  return `${tpl}${skin}-换皮-${record.createdAt.slice(0, 10)}`;
}

export function reskinZipFilename(record: Pick<ReskinRunRecord, 'templateId' | 'templateName' | 'skinName' | 'createdAt'>): string {
  return `${reskinExportBaseName(record)}.zip`;
}

export async function collectReskinRunFiles(runId: string): Promise<{ record: ReskinRunRecord; files: Record<string, Uint8Array> }> {
  const record = await getRun(runId);
  if (!record || !isRunExportable(record)) throw new Error('RESKIN_RUN_NOT_DONE');
  const template = await findRunTemplate(record.templateId, record.templateVersion);
  if (!template) throw new Error('RESKIN_TEMPLATE_CHANGED');
  const files = await loadTemplateSpineFiles(template);
  const read = async (key: string) => bytesOf((await getBlob(key))!);
  if (isLegacyRun(record)) {
    const keys = await listBlobKeys(runId);
    const partPrefix = `${runId}:part:`;
    const pages = [{ name: files.pageName, png: await read(blobKey.page(runId)) }];
    const loadedBase = await loadTemplateForReskin(template).catch(() => null);
    const baseImages = new Map<string, RgbaImage>();
    if (loadedBase) {
      for (const part of template.runtimeSets[0].parts) {
        const orig = loadedBase.originals.get(part.regionName);
        baseImages.set(part.regionName, orig ?? extractOriginalPart(loadedBase.pagePma, part.region));
      }
    }
    const outputImages = unpackStraightRegionsFromAtlasPages(files.atlasText, pages);
    const pixiQa = await loadPixiSpineRuntimeForQa();
    const diffQa = executeDifferentialQaWithPixi(pixiQa, {
      template,
      baseSkelBytes: files.skeletonBytes,
      outputSkelBytes: files.skeletonBytes,
      baseImages,
      outputImages,
      baseAtlasText: files.atlasText,
      outputAtlasText: files.atlasText,
    });
    if (diffQa.critical) throw new Error('RESKIN_EXPORT_QA_CRITICAL');
    if (diffQa.warnings.length) {
      record.warnings = [...new Set([...record.warnings, ...diffQa.warnings])];
    }
    record.differentialQa = diffQa.summary;
    await persistRun(record).catch(() => undefined);
    const legacyManifest = JSON.parse(await (await getBlob(blobKey.manifest(runId)))!.text()) as Record<string, unknown>;
    legacyManifest.differentialQa = diffQa.summary;
    const extras = await buildSpineEditorExtras({
      skeletonName: files.skeletonName, skeletonBytes: files.skeletonBytes,
      atlasText: files.atlasText, pages, outputScale: 1,
    });
    return {
      record,
      files: buildReskinZipFiles({
        skeletonName: files.skeletonName, skeletonBytes: files.skeletonBytes, atlasName: files.atlasName, atlasText: files.atlasText,
        pages,
        parts: await Promise.all(keys.filter((key) => key.startsWith(partPrefix)).sort().map(async (key) => ({ regionName: key.slice(partPrefix.length), png: await read(key) }))),
        ...extras,
        sheets: await Promise.all(Array.from({ length: record.sheetCount }, (_, index) => read(blobKey.sheet(runId, index)))),
        results: await Promise.all(Array.from({ length: record.sheetCount }, (_, index) => read(blobKey.result(runId, index)))),
        manifest: legacyManifest,
      }),
    };
  }
  const withResults: number[] = [];
  for (let index = 0; index < record.requests.length; index += 1) {
    if (record.requests[index].status === 'received' && (await getBlob(blobKey.sheet(runId, index))) && (await getBlob(blobKey.result(runId, index)))) withResults.push(index);
  }
  const picked = Object.entries(record.picks).filter(([, index]) => index !== ORIGINAL_VERSION).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const manifest = {
    schemaVersion: 'reskin-run-manifest-2', templateId: record.templateId, ...(record.templateName ? { templateName: record.templateName } : {}), ...(record.skinName ? { skinName: record.skinName } : {}), ...(record.batchId ? { batchId: record.batchId } : {}), templateVersion: record.templateVersion, createdAt: record.createdAt,
    partMode: record.partMode ?? 'template',
    referenceSha256: await workflowBlobHash((await getBlob(blobKey.reference(runId)))!), remoteModelId: record.remoteModelId, fake: record.fake,
    requests: record.requests.map((request, index) => ({
      kind: request.kind, group: request.group, note: request.note, operationId: request.operationId, finalPrompt: request.finalPrompt,
      regions: regionsOf(request), status: request.status, debugIndex: withResults.includes(index) ? withResults.indexOf(index) + 1 : null,
      ...(request.partMode ? { partMode: request.partMode } : {}),
      ...(request.freeParts ? { freeParts: Object.keys(request.freeParts) } : {}),
      ...(request.kind === 'weapon' ? { weapon: request.weapon ?? null } : {}), ...(request.heads ? { heads: true } : {}), ...(request.uploaded ? { uploaded: true } : {}),
    })),
    picks: record.picks, weaponLength: record.weaponLength ?? 100, weaponTurn: record.weaponTurn ?? 0, outputScale: record.outputScale ?? 1, head: { size: record.headSize ?? 100, rise: record.headRise ?? 0, shift: record.headShift ?? 0, turn: record.headTurn ?? 0 },
    ...(record.poseClamp !== undefined ? { poseClamp: record.poseClamp } : {}),
    ...(record.poseFidelityBlend ? { poseFidelityBlend: true } : {}),
    ...(record.ribbonMode ? { ribbonMode: record.ribbonMode } : {}),
    ...(record.backAccessoryEnabled !== undefined ? { backAccessoryEnabled: record.backAccessoryEnabled } : {}),
    ...(record.hiddenWeaponSlots?.length ? { hiddenWeaponSlots: record.hiddenWeaponSlots } : {}),
    ...(record.autoHiddenRegions?.length ? { autoHiddenRegions: record.autoHiddenRegions } : {}),
    widen: record.widen ? { enabled: record.widen.enabled, reason: record.widen.reason, parts: record.widen.parts, heads: record.widen.heads ?? [], mode: record.widen.mode ?? 'pose', limit: record.widen.limit ?? GROWTH_LIMIT } : null,
    ...(record.partWiden && Object.keys(record.partWiden).length ? { partWiden: record.partWiden } : {}),
    parts: picked.map(([regionName, index]) => ({ regionName, request: index, suspect: record.requests[index].suspects.includes(regionName) })),
    selfCheck: presetOf(template)?.selfCheck ?? null, warnings: record.warnings,
  };
  const output = await outputOf(runId);
  // The single parts in the pixels the pages have (and expanded/filled/pose-guarded as configured).
  const preparedForParts = await preparedForRecord(record).catch(() => null);
  const dualExportActive = isDualDomainWaveActive(record);
  const needsPoseGuardExport = !dualExportActive && record.pipelineVersion !== 2 && record.pose != null && (record.poseClamp === true || record.poseFidelityBlend === true);
  const poseCtxForExport = !dualExportActive && record.pipelineVersion !== 2 && preparedForParts && (needsPoseGuardExport || (record.pose != null && (record.partMode ?? 'template') !== 'free'))
    ? await poseReferenceContextOf(record, preparedForParts.template, preparedForParts.prepared)
    : null;
  const softClampForExport = preparedForParts && needsPoseGuardExport ? await softClampRegionsOf(record, preparedForParts.template) : undefined;
  const partScale: 1 | 2 = record.outputScale === SHARP_SCALE ? SHARP_SCALE : 1;
  const finalSkeletonBytes = output?.skeleton ?? files.skeletonBytes;
  const finalAtlasText = output?.atlasText ?? files.atlasText;
  const finalPages = output ? await Promise.all(output.pages.map(async (entry) => ({ name: entry.name, png: await bytesOf(entry.blob) }))) : [{ name: files.pageName, png: await read(blobKey.page(runId)) }];

  // Guard binary `.skel` & `.atlas` readability UPFRONT so corrupted output bytes ALWAYS throw `RESKIN_EXPORT_QA_CRITICAL`
  // instead of crashing inside `parseAtlasText` or `buildSpineEditorExtras` with a raw `RangeError`!
  let finalAtlasRegions: ReturnType<typeof parseAtlasText>['pages'][number]['regions'];
  try {
    readSkel(finalSkeletonBytes);
    finalAtlasRegions = parseAtlasText(finalAtlasText).pages.flatMap((p) => p.regions);
  } catch {
    throw new Error('RESKIN_EXPORT_QA_CRITICAL');
  }

  const exportHeadExtras = await headExtraRegionsForRecord(record, template);
  // Collect full-resolution straight-alpha part images & hidden regions so `images/` preserves 2x sharpness without PMA loss!
  const directStraightParts = new Map<string, RgbaImage>();
  const hiddenRegions = new Set<string>([
    ...(record.autoHiddenRegions ?? []),
    ...(record.dualDomain?.paperDollBundle.supersededTemplateRegions ?? []),
  ]);
  const builtParts: Array<{ regionName: string; png: Uint8Array }> = [];
  for (const [regionName, index] of picked) {
    if (record.requests[index]?.hidden === true || (preparedForParts && isAutoSuppressedHeadExtra(record, preparedForParts.prepared, index, regionName, exportHeadExtras))) {
      hiddenRegions.add(regionName);
      builtParts.push({ regionName, png: await read(blobKey.version(runId, index, regionName)) });
      continue;
    }
    if (dualExportActive || record.requests[index]?.dualDomainKind || !preparedForParts?.prepared.originals.has(regionName)) {
      let verImg = await versionImage(runId, index, regionName);
      if (partScale === SHARP_SCALE) {
        const detail = record.requests[index]?.uploaded ? await uploadDetail(record, index) : null;
        verImg = detail && detail.width === verImg.width * SHARP_SCALE && detail.height === verImg.height * SHARP_SCALE
          ? detail
          : resizeRgba(verImg, verImg.width * SHARP_SCALE, verImg.height * SHARP_SCALE);
      }
      const atlasEntry = finalAtlasRegions.find((r) => r.name === regionName);
      const origMatch = atlasEntry?.lines.find((l) => l.trimStart().startsWith('orig:'))?.split(':')[1]?.split(',').map((v) => Number(v.trim()));
      if (!origMatch || (origMatch[0] === verImg.width && origMatch[1] === verImg.height)) {
        directStraightParts.set(regionName, verImg);
      }
      builtParts.push({ regionName, png: encodeBrowserRgbaPng(verImg) });
      continue;
    }
    if (!preparedForParts) {
      const png = await read(blobKey.version(runId, index, regionName));
      directStraightParts.set(regionName, decodePng(png));
      builtParts.push({ regionName, png });
      continue;
    }
    const isHeadPart = record.requests[index]?.heads === true && preparedForParts.prepared.heads.has(regionName);
    let img: RgbaImage;
    if (isHeadPart) {
      const headPlaced = await placedHead(record, preparedForParts.prepared, preparedForParts.template, index, regionName);
      const box = output?.skeleton ? parseAtlasText(finalAtlasText).pages.flatMap((p) => p.regions).find((r) => r.name === regionName) : null;
      if (partScale === SHARP_SCALE) {
        const drawn = (await placedHeadAtScale(record, preparedForParts.prepared, preparedForParts.template, index, regionName, SHARP_SCALE)).image;
        img = drawn;
        // Align to final atlas box if padded
        if (box && (box.packedWidth !== drawn.width || box.packedHeight !== drawn.height)) {
          img = undefined as unknown as RgbaImage; // let cleanBundle unpack exact placed head frame from 2x atlas
        }
      } else {
        img = box ? undefined as unknown as RgbaImage : headPlaced.image;
      }
      const partImg = await versionInCurrentBox(record, preparedForParts.prepared, index, regionName, partScale);
      builtParts.push({ regionName, png: await bytesOf(pngBlob(partImg)) });
      if (img) directStraightParts.set(regionName, img);
      continue;
    }
    if (record.requests[index]?.kind === 'weapon') {
      // Reshaped weapons are cropped/scaled into their exact placed box in the atlas; let cleanBundle extract at full 2x scale or store part preview.
      const partImg = await versionInCurrentBox(record, preparedForParts.prepared, index, regionName, partScale);
      builtParts.push({ regionName, png: await bytesOf(pngBlob(partImg)) });
      continue;
    }
    img = await versionInCurrentBox(record, preparedForParts.prepared, index, regionName, partScale);
    const freeBox = record.requests[index]?.freeParts?.[regionName];
    if (freeBox && (poseCtxForExport || exportHeadExtras.size) && (needsPoseGuardExport || exportHeadExtras.size > 0)) {
      img = applyPoseGuard(record, preparedForParts.prepared, index, regionName, img, freeBox, poseCtxForExport, softClampForExport, exportHeadExtras);
    }
    // Only feed directStraightParts when dimensions match the atlas region's `orig` size at `partScale` (no extra ring padding mismatch).
    const atlasEntry = parseAtlasText(finalAtlasText).pages.flatMap((p) => p.regions).find((r) => r.name === regionName);
    const origMatch = atlasEntry?.lines.find((l) => l.trimStart().startsWith('orig:'))?.split(':')[1]?.split(',').map((v) => Number(v.trim()));
    if (!origMatch || (origMatch[0] === img.width && origMatch[1] === img.height)) {
      directStraightParts.set(regionName, img);
    }
    builtParts.push({ regionName, png: await bytesOf(pngBlob(img)) });
  }

  // Reference artwork folder (`参考图/`) + optional 1:1 `[REF_同姿势母版]` backdrop slot inside `.spine` editor project.
  const references: Array<{ fileName: string; png: Uint8Array }> = [];
  if (record.design != null) {
    const designFile = await getBlob(blobKey.result(runId, record.design));
    if (designFile) {
      const designImg = await decodeResult(designFile).catch(() => null);
      if (designImg) references.push({ fileName: '三视图设定图.png', png: encodeBrowserRgbaPng(designImg) });
    }
  }
  let poseReference: PoseReferenceOverlayInput | null = null;
  if (record.pose != null) {
    const poseFile = await poseBlob(record, record.pose);
    if (poseFile) {
      const poseImg = await decodeResult(poseFile).catch(() => null);
      if (poseImg) {
        references.push({ fileName: '同姿势母版.png', png: encodeBrowserRgbaPng(poseImg) });
        if (record.pipelineVersion === 2 || (record.partMode ?? 'template') === 'free' || !poseCtxForExport?.frame.bones[0]) {
          const stage = prepareCrossStructurePoseStage({
            template,
            skelBytes: files.skeletonBytes,
            canvasSize: GUIDE_SIZE,
          });
          const b0 = stage.viewport.bones[0];
          const cornerHasAlpha = poseImg.rgba[3] < 250;
          const cleanRefImg = cornerHasAlpha
            ? poseImg
            : isNeutralStudioBackground([poseImg.rgba[0], poseImg.rgba[1], poseImg.rgba[2]])
              ? ((await loadPoseMasterMatted(record).catch(() => null)) ?? poseImg)
              : extractExplodedSheet(poseImg, record.requests[record.pose]?.plan.backgroundColor);
          if (b0) {
            poseReference = {
              image: cleanRefImg,
              worldToImage: [
                stage.viewport.scale,
                0,
                0,
                stage.viewport.scale,
                stage.viewport.worldToImage[4],
                stage.viewport.worldToImage[5],
              ],
              rootBoneWorld: { ...b0, c: -b0.c, d: -b0.d, worldY: -b0.worldY },
              guideSize: stage.viewport.canvasSize,
            };
          }
        } else if (poseCtxForExport?.frame.bones[0]) {
          poseReference = {
            image: poseImg,
            worldToImage: poseCtxForExport.frame.worldToImage,
            rootBoneWorld: poseCtxForExport.frame.bones[0],
            guideSize: poseCtxForExport.frame.guide.width,
          };
        }
      }
    }
  }

  // Mandatory Stage 6 Export Differential QA Gate (`runDifferentialReskinQa`) BEFORE `buildSpineEditorExtras`!
  const baseImages = new Map<string, RgbaImage>();
  const loadedBaseForQa = preparedForParts ? null : await loadTemplateForReskin(template).catch(() => null);
  for (const part of template.runtimeSets[0].parts) {
    const fromPrep = preparedForParts?.prepared.templateOriginals.get(part.regionName)
      ?? preparedForParts?.prepared.originals.get(part.regionName);
    if (fromPrep) {
      baseImages.set(part.regionName, fromPrep);
    } else if (preparedForParts?.prepared.pagePma) {
      baseImages.set(part.regionName, extractOriginalPart(preparedForParts.prepared.pagePma, part.region));
    } else if (loadedBaseForQa) {
      const orig = loadedBaseForQa.originals.get(part.regionName);
      baseImages.set(part.regionName, orig ?? extractOriginalPart(loadedBaseForQa.pagePma, part.region));
    }
  }
  const outputImages = unpackStraightRegionsFromAtlasPages(finalAtlasText, finalPages);
  for (const [regionName, img] of directStraightParts) {
    if (!outputImages.has(regionName)) outputImages.set(regionName, img);
  }
  const pixiQa = await loadPixiSpineRuntimeForQa();
  const diffQa = executeDifferentialQaWithPixi(pixiQa, {
    template,
    baseSkelBytes: files.skeletonBytes,
    outputSkelBytes: finalSkeletonBytes,
    baseImages,
    outputImages,
    baseAtlasText: files.atlasText,
    outputAtlasText: finalAtlasText,
    hiddenRegions,
    hiddenWeaponSlots: record.hiddenWeaponSlots,
  });
  if (diffQa.critical) throw new Error('RESKIN_EXPORT_QA_CRITICAL');
  const exportWarnings = diffQa.warnings.length
    ? [...new Set([...record.warnings, ...diffQa.warnings])]
    : record.warnings;
  record.warnings = exportWarnings;
  record.differentialQa = diffQa.summary;
  await persistRun(record).catch(() => undefined);

  const extras = await buildSpineEditorExtras({
    skeletonName: files.skeletonName,
    skeletonBytes: finalSkeletonBytes,
    atlasText: finalAtlasText,
    pages: finalPages,
    outputScale: partScale,
    directStraightParts,
    hiddenRegions,
    poseReference,
  });

  const manifestWithQa = {
    ...manifest,
    warnings: exportWarnings,
    differentialQa: diffQa.summary,
  };

  const explodedEntries: Array<{ raw: Uint8Array; transparent: Uint8Array | null }> = [];
  for (const [index, request] of record.requests.entries()) {
    if (request.kind !== 'exploded' || request.status !== 'received') continue;
    const rawBlob = await getBlob(blobKey.result(runId, index));
    if (!rawBlob) continue;
    const transparentBlob = await getBlob(blobKey.exploded(runId, index));
    explodedEntries.push({ raw: await bytesOf(rawBlob), transparent: transparentBlob ? await bytesOf(transparentBlob) : null });
  }
  return {
    record,
    files: buildReskinZipFiles({
      skeletonName: files.skeletonName, atlasName: files.atlasName,
      skeletonBytes: finalSkeletonBytes, atlasText: finalAtlasText,
      pages: finalPages,
      parts: builtParts,
      ...(references.length ? { references } : {}),
      ...extras,
      sheets: await Promise.all(withResults.map((index) => read(blobKey.sheet(runId, index)))),
      results: await Promise.all(withResults.map((index) => read(blobKey.result(runId, index)))),
      ...(explodedEntries.length ? { exploded: explodedEntries } : {}),
      manifest: manifestWithQa,
    }),
  };
}

export async function exportReskinRunZip(runId: string): Promise<Blob> {
  const { files } = await collectReskinRunFiles(runId);
  return new Blob([zipReskinFiles(files) as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
}

/** Exports multiple completed/previewable runs into one ZIP archive, each under its own `{template}-{skin}` folder. */
export async function exportReskinBatchZip(runIds: string[]): Promise<{ blob: Blob; exportedCount: number; skippedCount: number }> {
  const entries: Array<{ folderName: string; files: Record<string, Uint8Array> }> = [];
  let skippedCount = 0;
  for (const runId of runIds) {
    const rec = await getRun(runId);
    if (!rec || !isRunExportable(rec)) {
      skippedCount += 1;
      continue;
    }
    try {
      const { record, files } = await collectReskinRunFiles(runId);
      const base = sanitizeFileSegment(record.templateName ?? record.templateId, 'spine');
      const folderName = record.skinName ? `${base}-${sanitizeFileSegment(record.skinName)}` : base;
      entries.push({ folderName, files });
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      if (code === 'RESKIN_RUN_NOT_DONE') {
        skippedCount += 1;
        continue;
      }
      throw error;
    }
  }
  if (!entries.length) throw new Error('RESKIN_RUN_NOT_DONE');
  const bytes = buildBatchReskinZip(entries);
  return {
    blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
    exportedCount: entries.length,
    skippedCount,
  };
}
