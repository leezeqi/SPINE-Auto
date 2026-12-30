import { reskinModelIssue } from '../../../domain/api-settings/dmxImageBindingManifest.ts';
import { IDRAW_PROVIDER_PROFILE_ID } from '../../../domain/api-settings/idrawImageCatalog.ts';
import { prepareImageInput } from '../../image-processing/browserImageInput';
import { encodeBrowserRgbaPng } from '../../image-processing/browserPngCodec';
import type { StaticTemplate } from '../../template-index/staticTemplateContracts';
import type { ExtractedAppendagePart } from '../core/appendageSheet.ts';
import type { ClothChainInfo } from '../core/clothChains.ts';
import type {
  PartPlacement, ReskinRequest, ReskinRibbonMode, ReskinRunRecord, RgbaImage, SheetPlan, WidenedPart,
} from '../core/contracts.ts';
import type { Mask } from '../core/distance.ts';
import type { HandRegionInfo } from '../core/handTopology.ts';
import { GROWTH_LIMIT, widenEvenly } from '../core/growth.ts';
import { createImage } from '../core/image.ts';
import { pickStudioGrayBackground } from '../core/neuralMatting.ts';
import type { ExtractedPaperDollPart } from '../core/paperDollSheet.ts';
import type { PreparedReskin } from '../core/pipeline.ts';
import type { PoseAuditReport, PoseReferenceContext } from '../core/poseConsistency.ts';
import type { PoseFrame } from '../core/poseGeometry.ts';
import type { ReskinQaReport } from '../core/qaGate.ts';
import { resizeRgba } from '../core/resample.ts';
import { sliceMultiViewPoseResult } from '../core/viewGroups.ts';
import {
  isLegacyRun, latestCompletedSheetGroup, latestSheetGroup, producedRegionsOf,
} from '../core/revisions.ts';
import { canBeSharp, sharpBase, type SharpBase } from '../core/sharpOutput.ts';
import { pickBackgroundColor } from '../core/sheet.ts';
import type { SlotAlignmentPlan } from '../core/slotAlignment.ts';
import { hasSideClothChains } from '../core/clothChains.ts';
import { broadcastRunsChanged, withRunLock } from '../runLocks';
import { blobKey, deleteRun, getBlob, getRun, listBlobKeys, putBlob, saveRun, saveRunWith } from '../storage';
import { decodePng, loadTemplateSpineFiles } from '../templateFiles';
import { findRunTemplate } from '../templateLibrary';
import {
  MAX_REFERENCE_BYTES, MAX_REFERENCE_SIDE, MAX_UPLOAD_SIDE, REFERENCE_THUMB_MAX_SIDE,
  type ActiveRibbonStrategy,
} from './types.ts';

export const cancelRequested = new Set<string>();
export const deletedRuns = new Set<string>();
export const active = new Set<string>();
export const cancelledOperations = new Set<string>();

export const isDeleted = (runId: string) => deletedRuns.has(runId);
export const deletedError = () => new Error('RESKIN_RUN_DELETED');
export const runIdOfKey = (key: string) => { const at = key.indexOf(':'); return at >= 0 ? key.slice(0, at) : key; };

export function evictViewBlobCachesForRun(runId: string): void {
  if (!runId) return;
  const prefix = `${runId}:`;
  for (const key of [...currentSheetBlobCache.keys()]) {
    if (key.startsWith(prefix)) currentSheetBlobCache.delete(key);
  }
  for (const key of [...partThumbBlobCache.keys()]) {
    if (key.startsWith(prefix)) partThumbBlobCache.delete(key);
  }
}

export function evictDecodedCachesForBlobKey(key: string): void {
  imageCache.delete(key);
  const runId = runIdOfKey(key);
  const resultPrefix = `${runId}:result:`;
  if (key.startsWith(resultPrefix)) {
    const reqIdx = key.slice(resultPrefix.length);
    sharpCuts.delete(`${runId}:${reqIdx}`);
    freeNeuralMatteCache.delete(`${runId}:neural-free:${reqIdx}`);
  }
}

export async function persistRun(record: ReskinRunRecord): Promise<void> {
  if (isDeleted(record.runId)) throw deletedError();
  await saveRun(record);
  broadcastRunsChanged(record.runId, 'updated');
}

export async function persistRunWith(record: ReskinRunRecord, blobs: Array<[key: string, blob: Blob | null]>): Promise<void> {
  if (isDeleted(record.runId)) throw deletedError();
  for (const [key] of blobs) {
    evictDecodedCachesForBlobKey(key);
  }
  evictViewBlobCachesForRun(record.runId);
  await saveRunWith(record, blobs);
  broadcastRunsChanged(record.runId, 'updated');
}

export async function persistBlob(key: string, blob: Blob): Promise<void> {
  const runId = runIdOfKey(key);
  if (isDeleted(runId)) throw deletedError();
  evictDecodedCachesForBlobKey(key);
  evictViewBlobCachesForRun(runId);
  await putBlob(key, blob);
}

export async function requireRun(runId: string): Promise<ReskinRunRecord> {
  const record = await getRun(runId);
  if (!record) throw new Error('RESKIN_RUN_NOT_FOUND');
  return record;
}

/** Exclusive cross-tab mutation wrapper: refuses concurrent edits on the same runId across tabs or within this tab. */
export async function runExclusiveMutation<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  if (active.has(runId)) throw notReady();
  const locked = await withRunLock(runId, fn);
  if (!locked.acquired) throw notReady();
  return locked.value;
}

/** Map-compatible bounded LRU cache to prevent unbounded RAM growth across batch runs. */
export function createBoundedCache<K, V>(maxEntries: number) {
  const map = new Map<K, V>();
  return {
    get(key: K): V | undefined {
      if (!map.has(key)) return undefined;
      const val = map.get(key)!;
      map.delete(key);
      map.set(key, val);
      return val;
    },
    set(key: K, value: V) {
      if (map.has(key)) map.delete(key);
      map.set(key, value);
      while (map.size > maxEntries) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
      return this;
    },
    has(key: K): boolean { return map.has(key); },
    delete(key: K): boolean { return map.delete(key); },
    keys(): IterableIterator<K> { return map.keys(); },
    clear(): void { map.clear(); },
  };
}

/** By run; `key` says which outlines it was prepared with, as another tab may have chosen others since. */
export const preparedCache = new Map<string, { key: string; prepared: Promise<PreparedReskin> }>();
export const evenWidenCache = new Map<string, WidenedPart | null>();
export const imageCache = createBoundedCache<string, RgbaImage>(96);
export const originalPngCache = createBoundedCache<string, Blob>(96);
export const currentSheetBlobCache = createBoundedCache<string, Blob>(32);
export const partThumbBlobCache = createBoundedCache<string, Blob>(160);
let emptyThumb32Blob: Blob | null = null;
export function getEmptyThumb32Blob(): Blob {
  return (emptyThumb32Blob ??= pngBlob(createImage(32, 32)));
}
export const spineFilesCache = createBoundedCache<string, ReturnType<typeof loadTemplateSpineFiles>>(8);
/** Cached idle PoseFrame per template version, shared across widening, free-mode extraction, back-accessory, and pose-guard. */
export const poseFrameCache = new Map<string, Promise<PoseFrame>>();
/** Cached template multi-bone cloth chains per template version + pose source (`idle` or `setup`). */
export const clothChainsCache = new Map<string, ClothChainInfo[]>();
/** Cached aligned pose-reference context per run + pose revision. */
export const poseRefCtxCache = createBoundedCache<string, Promise<PoseReferenceContext | null>>(6);
/** Cached pure-CPU pose-extracted active idle heads per run + pose revision (for pre-anchoring HEAD and post-generation facing lock). */
export const poseHeadsCache = createBoundedCache<string, Promise<Map<string, RgbaImage>>>(8);
/** Cached per-part pose decomposition map per run + pose + mode + layout placements. */
export const poseDecomposeCache = createBoundedCache<string, Promise<Map<string, RgbaImage>>>(8);
/** Monotonic local output revision counter per run for invalidating cached pose audits. */
export const outputRevision = new Map<string, number>();
export const poseAuditCache = createBoundedCache<string, { key: string; report: PoseAuditReport | null }>(16);
/** Cached extracted Dual-Domain parts per run + wave + sheet revisions so local toggles rebuild in <30ms without re-running ONNX. */
export const dualDomainExtractCache = createBoundedCache<string, Promise<{ appendageParts: ExtractedAppendagePart[]; paperDollParts: ExtractedPaperDollPart[] }>>(8);
/** Cached guide-space outside mask claimed by backAccessory per run + pose revision, so free-mode body slots never duplicate ribbons. */
export const backAccessoryOutsideMaskCache = createBoundedCache<string, Mask | null>(12);
/** The parts of one request's result at the sharp output's size, by run and request. */
export const sharpCuts = createBoundedCache<string, Promise<Map<string, RgbaImage>>>(12);
/** Small LRU of templates at 2x size (at most 2 kept, ~60 MB each) so parallel runs across templates do not thrash. */
export const sharpTemplateCache = new Map<string, SharpBase>();
export const freeNeuralMatteCache = new Map<string, Promise<Map<string, { detail: RgbaImage; suspect: boolean }> | null>>();
/** Local pose-consistency audit cached per output revision so repeated view loads stay instantaneous and never send requests. */
export const qaReportCache = new Map<string, { key: string; report: ReskinQaReport }>();
export const refreshing = new Map<string, Promise<void>>();
export const lookingAtPoses = new Map<string, Promise<void>>();
export const weaponGrippingHandsCache = new Map<string, Set<string>>();
export const handTopologyCache = new Map<string, Map<string, HandRegionInfo>>();
export const headExtraRegionsCache = new Map<string, Set<string>>();

export function forget(runId: string): void {
  preparedCache.delete(runId);
  poseAuditCache.delete(runId);
  qaReportCache.delete(runId);
  outputRevision.delete(runId);
  for (const key of [...imageCache.keys()]) if (key.startsWith(`${runId}:`)) imageCache.delete(key);
  for (const key of [...sharpCuts.keys()]) if (key.startsWith(`${runId}:`)) sharpCuts.delete(key);
  for (const key of [...originalPngCache.keys()]) if (key.startsWith(`${runId}:`)) originalPngCache.delete(key);
  for (const key of [...currentSheetBlobCache.keys()]) if (key.startsWith(`${runId}:`)) currentSheetBlobCache.delete(key);
  for (const key of [...partThumbBlobCache.keys()]) if (key.startsWith(`${runId}:`)) partThumbBlobCache.delete(key);
  for (const key of [...poseRefCtxCache.keys()]) if (key.startsWith(`${runId}:`)) poseRefCtxCache.delete(key);
  for (const key of [...poseHeadsCache.keys()]) if (key.startsWith(`${runId}:`)) poseHeadsCache.delete(key);
  for (const key of [...poseDecomposeCache.keys()]) if (key.startsWith(`${runId}:`)) poseDecomposeCache.delete(key);
  for (const key of [...backAccessoryOutsideMaskCache.keys()]) if (key.startsWith(`${runId}:`)) backAccessoryOutsideMaskCache.delete(key);
  for (const key of [...dualDomainExtractCache.keys()]) if (key.startsWith(`${runId}:`)) dualDomainExtractCache.delete(key);
  for (const key of [...freeNeuralMatteCache.keys()]) if (key.startsWith(`${runId}:`)) freeNeuralMatteCache.delete(key);
}

export function releaseRun(runId: string, clearCancel = false): void {
  active.delete(runId);
  if (deletedRuns.has(runId)) {
    forget(runId);
    cancelRequested.delete(runId);
    deletedRuns.delete(runId);
    void deleteRun(runId).catch(() => undefined);
  } else if (clearCancel) {
    cancelRequested.delete(runId);
  }
}

export const sheetTemplateBlobKey = (runId: string, index: number) => `${runId}:sheet-template:${index}`;
export const sheetPoseBlobKey = (runId: string, index: number) => `${runId}:sheet-pose:${index}`;
export const sheetPartOverrideBlobKey = (runId: string, regionName: string) => `${runId}:sheet-part-override:${regionName}`;
export const sheetPartBaselineBlobKey = (runId: string, regionName: string) => `${runId}:sheet-part-baseline:${regionName}`;

/** Lists run-scoped Step 3 single-part override/baseline blob keys whose `regionName` is not in `keepRegions`, for clean deletion. */
export async function staleSheetPartOverrideBlobs(runId: string, keepRegions?: ReadonlySet<string>): Promise<Array<[string, null]>> {
  const overridePrefix = `${runId}:sheet-part-override:`;
  const baselinePrefix = `${runId}:sheet-part-baseline:`;
  return (await listBlobKeys(runId))
    .filter((key) => {
      if (key.startsWith(overridePrefix)) {
        const region = key.slice(overridePrefix.length);
        return !keepRegions?.has(region);
      }
      if (key.startsWith(baselinePrefix)) {
        const region = key.slice(baselinePrefix.length);
        return !keepRegions?.has(region);
      }
      return false;
    })
    .map((key) => [key, null]);
}
/** Run-scoped blob key for the composite/legacy back accessory PNG. */
export const backAccessoryBlobKey = (runId: string) => `${runId}:back-accessory`;
/** Run-scoped blob key for one side-split Route B ribbon strand PNG. */
export const backAccessoryStrandBlobKey = (runId: string, regionName: string) => `${runId}:back-accessory:${regionName}`;
/** Run-scoped blob key for the costume-free Anatomical Rig Mannequin Guide (`pipelineVersion === 2`). */
export const mannequinGuideBlobKey = (runId: string) => `${runId}:mannequin-guide`;
/** Run-scoped blob key for the desaturated grayscale + faceless Q-chibi AI pose guide (`reskin-pose`), eliminating stick-figure ambiguity & costume color leakage. */
export const poseAiGuideBlobKey = (runId: string) => `${runId}:pose-ai-guide:v3`;
/** Run-scoped blob key for the 1:1 `pixiWorldToImage`-aligned transparent Anatomical Rig Mannequin Guide (`reskin-pose-master` in `free` mode). */
export const freeMannequinGuideBlobKey = (runId: string) => `${runId}:pose-mannequin-guide:v2`;
/** Run-scoped blob key for a sliced per-view panel extracted from a multi-view composite pose image. */
export const viewPosePanelBlobKey = (runId: string, poseIndex: number, viewGroupId: string) => `${runId}:view-pose-panel:v3:${poseIndex}:${viewGroupId}`;
/** Run-scoped blob key for the cached multi-view composite pose guide (`1536x1024`). */
export const multiViewPoseGuideBlobKey = (runId: string, signature: string) => `${runId}:multi-view-pose-guide:v4:${signature}`;
/** Run-scoped blob key for a single secondary view's grayscale pose guide (`1024x1024` or composite panel). */
export const viewPoseGuideBlobKey = (runId: string, viewGroupId: string) => `${runId}:view-pose-guide:v4:${viewGroupId}`;

/** Lists run-scoped back-accessory blob keys (composite + per-strand) not in `keepKeys` for clean deletion. */
export async function staleBackAccessoryBlobs(runId: string, keepKeys?: ReadonlySet<string>): Promise<Array<[string, null]>> {
  const base = backAccessoryBlobKey(runId);
  const strandPrefix = `${base}:`;
  return (await listBlobKeys(runId))
    .filter((key) => (key === base || key.startsWith(strandPrefix)) && !keepKeys?.has(key))
    .map((key) => [key, null]);
}

export const slotAlignmentKey = (plan: SlotAlignmentPlan | null | undefined) => (
  plan
    ? `${plan.omittedRegions.join(',')}|${plan.absorptions.map((a) => `${a.hostRegion}:${a.expandTier}:${(a.directions ?? []).join('')}`).join(';')}|${(plan.trims ?? []).map((t) => `${t.regionName}:${t.trimEdges.join('')}:${Math.round(t.trimRatio * 100)}`).join(';')}`
    : ''
);
export const customSheetPartOverridesKey = (record: ReskinRunRecord) => (
  Object.entries(record.customSheetPartOverrides ?? {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, rev]) => `${name}=${rev}`)
    .join(';')
);
export const partWidenKey = (record: ReskinRunRecord) => Object.entries(record.partWiden ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, entry]) => `${name}=${entry.limit}`).join(';');
export const outlinesKey = (record: ReskinRunRecord) => `${isLegacyRun(record) ? 'legacy' : ''}${record.partMode ?? 'template'}:${latestSheetGroup(record.requests)}/${latestCompletedSheetGroup(record.requests) ?? ''}:${record.pose ?? ''}:${record.pose != null && record.requests[record.pose]?.head?.changed ? 'turned' : ''}/${record.widen?.enabled ? `${record.widen.mode ?? 'pose'}:${record.widen.limit ?? GROWTH_LIMIT}:${Object.keys(record.widen.parts).join(',')}` : ''}|${partWidenKey(record)}|${slotAlignmentKey(record.slotAlignment)}|${customSheetPartOverridesKey(record)}`;

export function cachedEvenWiden(template: StaticTemplate, regionName: string, original: RgbaImage, limit: number): WidenedPart | null {
  const key = `${template.templateId}:${template.version}:${regionName}:${limit}`;
  if (evenWidenCache.has(key)) return evenWidenCache.get(key)!;
  const result = widenEvenly(original, limit);
  if (evenWidenCache.size >= 64) evenWidenCache.delete(evenWidenCache.keys().next().value!);
  evenWidenCache.set(key, result);
  return result;
}

export const boxOfImage = (image: { width: number; height: number }): PartPlacement => ({ width: image.width, height: image.height, offsetX: 0, offsetY: 0 });

export function requestOutlineMeta(record: ReskinRunRecord, prepared: PreparedReskin, regions: string[]): Pick<ReskinRequest, 'placements' | 'widenLimits'> {
  const placements: Record<string, PartPlacement> = {}, widenLimits: Record<string, number> = {};
  for (const regionName of regions) {
    if (prepared.heads.has(regionName)) continue;
    const widened = prepared.widened.get(regionName);
    if (widened) placements[regionName] = widened.placement;
    if (record.partWiden && regionName in record.partWiden) widenLimits[regionName] = record.partWiden[regionName].limit;
  }
  return {
    ...(Object.keys(placements).length ? { placements } : {}),
    ...(Object.keys(widenLimits).length ? { widenLimits } : {}),
  };
}

export function versionPlacementOf(record: ReskinRunRecord, prepared: PreparedReskin, requestIndex: number, regionName: string, versionSize: { width: number; height: number }): PartPlacement {
  const request = record.requests[requestIndex], original = prepared.templateOriginals.get(regionName)!;
  if (request?.placements?.[regionName]) return request.placements[regionName];
  const stepOne = record.widen?.enabled ? record.widen.parts[regionName] : undefined;
  if (stepOne && stepOne.width === versionSize.width && stepOne.height === versionSize.height) return stepOne;
  if (original.width === versionSize.width && original.height === versionSize.height) return boxOfImage(original);
  return { width: versionSize.width, height: versionSize.height, offsetX: Math.round((original.width - versionSize.width) / 2), offsetY: Math.round((original.height - versionSize.height) / 2) };
}

export const poseCacheKey = (record: ReskinRunRecord) => `${record.runId}:${record.pose}:${Boolean(record.requests[record.pose!]?.head?.changed)}`;

/** Effective configured ribbon mode, mapping legacy `backAccessoryEnabled === false` to `'off'`. */
export function configuredRibbonMode(record: Pick<ReskinRunRecord, 'ribbonMode' | 'backAccessoryEnabled'>): ReskinRibbonMode {
  if (record.ribbonMode) return record.ribbonMode;
  if (record.backAccessoryEnabled === false) return 'off';
  return 'auto';
}

export function hasRouteARoutedRequests(record: ReskinRunRecord): boolean {
  const group = activeCompletedGroup(record);
  return record.requests.some(
    (request) => request.status === 'received'
      && request.clothChainRouted === true
      && ((request.kind === 'sheet' && request.group === group) || (request.kind === 'repaint' && request.group >= group)),
  );
}

export function hasReceivedSheetRequests(record: ReskinRunRecord): boolean {
  const group = activeCompletedGroup(record);
  return record.requests.some((request) => request.kind === 'sheet' && request.group === group && request.status === 'received');
}

export function hasUpgradedRibbonMeta(record: ReskinRunRecord): boolean {
  const meta = record.backAccessory;
  return Boolean(
    record.pose != null
    && meta
    && meta.poseIndex === record.pose
    && Array.isArray(meta.strands)
    && meta.strands.length > 0
    && meta.groundY !== undefined,
  );
}

/** Resolves the active ribbon strategy (`'cloth-chain'` Route A, `'ribbon-rig'` Route B, or `'off'`) universally across templates and legacy runs. */
export function resolveRibbonMode(input: {
  record: ReskinRunRecord;
  chains: readonly ClothChainInfo[];
  hasRibbonRig: boolean;
  forSheetLayout?: boolean;
}): ActiveRibbonStrategy {
  const { record, chains, hasRibbonRig, forSheetLayout = false } = input;
  const mode = configuredRibbonMode(record);
  const sideCloth = hasSideClothChains(chains);
  const anyCloth = chains.length > 0;

  if (mode === 'off') return 'off';
  if (mode === 'cloth-chain') return anyCloth ? 'cloth-chain' : 'off';
  if (mode === 'ribbon-rig') return hasRibbonRig || forSheetLayout ? 'ribbon-rig' : 'off';

  // 'auto' mode: strictly keep 1:1 original template parts & built-in cloth chains without injecting non-template external slots.
  // Users can still explicitly click `ribbon-rig` in the UI if they want procedural external ribbon strands on a rig without cloth chains.
  if ((record.partMode ?? 'template') === 'free') {
    return anyCloth ? 'cloth-chain' : 'off';
  }
  if (forSheetLayout) {
    if (sideCloth) return 'cloth-chain';
    return hasRibbonRig ? 'ribbon-rig' : 'off';
  }
  if (sideCloth) {
    if (hasRouteARoutedRequests(record) || (!hasReceivedSheetRequests(record) && (record.partMode ?? 'template') === 'free')) {
      return 'cloth-chain';
    }
    return hasRibbonRig ? 'ribbon-rig' : 'cloth-chain';
  }
  return hasRibbonRig ? 'ribbon-rig' : 'off';
}

export function getSharpTemplateBase(key: string, atlasText: string, pagePma: RgbaImage): SharpBase {
  const existing = sharpTemplateCache.get(key);
  if (existing) {
    sharpTemplateCache.delete(key);
    sharpTemplateCache.set(key, existing);
    return existing;
  }
  const base = sharpBase(atlasText, [pagePma]);
  if (sharpTemplateCache.size >= 2) sharpTemplateCache.delete(sharpTemplateCache.keys().next().value!);
  sharpTemplateCache.set(key, base);
  return base;
}

/** The template's skeleton and atlas, read once per template version. */
export function spineFilesOf(template: StaticTemplate): ReturnType<typeof loadTemplateSpineFiles> {
  const key = `${template.templateId}:${template.version}`;
  let cached = spineFilesCache.get(key);
  if (!cached) { cached = loadTemplateSpineFiles(template); spineFilesCache.set(key, cached); cached.catch(() => spineFilesCache.delete(key)); }
  return cached;
}

/** The run's template, refusing one that changed since the run started (its regions may have moved). */
export async function templateOf(record: ReskinRunRecord): Promise<StaticTemplate> {
  const template = await findRunTemplate(record.templateId, record.templateVersion);
  if (!template || template.version !== record.templateVersion) throw new Error('RESKIN_TEMPLATE_CHANGED');
  return template;
}

/** Run-scoped blob key for the ONNX-matted 2K Pose Master (`pipelineVersion === 2`). */
export const poseMasterMattedBlobKey = (runId: string, poseIndex: number) => `${runId}:pose-master-matted:${poseIndex}`;

/** Slices a received multi-view composite pose request (`multiViewPanels`) into individual per-view square blobs cached in storage. */
export async function ensureMultiViewPanelsSliced(record: ReskinRunRecord, index: number): Promise<Map<string, Blob>> {
  const req = record.requests[index];
  const out = new Map<string, Blob>();
  if (!req?.multiViewPanels?.length) return out;
  const missing: typeof req.multiViewPanels = [];
  for (const panel of req.multiViewPanels) {
    const existing = await getBlob(viewPosePanelBlobKey(record.runId, index, panel.viewGroupId));
    if (existing) out.set(panel.viewGroupId, existing);
    else missing.push(panel);
  }
  if (!missing.length) return out;
  const raw = await getBlob(blobKey.result(record.runId, index));
  if (!raw) return out;
  const decoded = await decodeResult(raw);
  const sliced = sliceMultiViewPoseResult(decoded, req.multiViewPanels, req.plan.width, req.plan.height);
  for (const [viewGroupId, img] of sliced) {
    const blob = pngBlob(img);
    await persistBlob(viewPosePanelBlobKey(record.runId, index, viewGroupId), blob);
    out.set(viewGroupId, blob);
  }
  return out;
}

/** A pose image as it is used: with its head put right where that was needed. */
export async function poseBlob(record: ReskinRunRecord, index: number): Promise<Blob | undefined> {
  const changed = record.requests[index].head?.changed ? await getBlob(blobKey.poseHead(record.runId, index)) : undefined;
  return changed ?? getBlob(blobKey.result(record.runId, index));
}

/** Returns the single-view front/primary protagonist pose blob: slices out the primary panel when `index` is a multi-view composite pose, else returns `poseBlob`. */
export async function protagonistPrimaryPoseBlob(record: ReskinRunRecord, index: number): Promise<Blob | undefined> {
  const req = record.requests[index];
  if (req?.multiViewPanels?.length) {
    const primaryPanel = req.multiViewPanels.find((p) => p.view === 'front' || p.viewGroupId === 'front') ?? req.multiViewPanels[0];
    const panels = await ensureMultiViewPanelsSliced(record, index);
    const panelBlob = panels.get(primaryPanel.viewGroupId);
    if (panelBlob) return panelBlob;
  }
  return poseBlob(record, index);
}

/** Resolves the approved pose image for a specific template `viewGroupId` (dedicated per-view pose or sliced panel from a multi-view composite pose; falls back to `record.pose` ONLY for `'front'`). */
export async function viewPoseBlob(record: ReskinRunRecord, viewGroupId: string): Promise<Blob | undefined> {
  const mappedIdx = record.viewPoses?.[viewGroupId];
  if (mappedIdx != null && record.requests[mappedIdx]?.status === 'received') {
    const req = record.requests[mappedIdx];
    if (req.multiViewPanels?.some((p) => p.viewGroupId === viewGroupId)) {
      const panels = await ensureMultiViewPanelsSliced(record, mappedIdx);
      const panelBlob = panels.get(viewGroupId);
      if (panelBlob) return panelBlob;
    }
    return poseBlob(record, mappedIdx);
  }
  // Check if `record.pose` itself is a multi-view composite containing `viewGroupId`
  if (record.pose != null && record.requests[record.pose]?.status === 'received') {
    const poseReq = record.requests[record.pose];
    if (poseReq.multiViewPanels?.some((p) => p.viewGroupId === viewGroupId)) {
      const panels = await ensureMultiViewPanelsSliced(record, record.pose);
      const panelBlob = panels.get(viewGroupId);
      if (panelBlob) return panelBlob;
    }
    if (viewGroupId === 'front') {
      return protagonistPrimaryPoseBlob(record, record.pose);
    }
  }
  return undefined;
}

export const projectIdOf = (runId: string) => `reskin-${runId}`;
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const errorCode = (error: unknown) => (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : error instanceof Error ? error.message : 'RESKIN_FAILED');
export const pngBlob = (image: RgbaImage) => new Blob([encodeBrowserRgbaPng(image) as Uint8Array<ArrayBuffer>], { type: 'image/png' });
export const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
export const notReady = () => new Error('RESKIN_RUN_NOT_READY');
export const regionsOf = (request: ReskinRequest) => producedRegionsOf(request);
export const slotRegionsOf = (request: ReskinRequest) => request.plan.slots.map((slot) => slot.regionName);
export const activeCompletedGroup = (record: ReskinRunRecord) => latestCompletedSheetGroup(record.requests) ?? latestSheetGroup(record.requests);
export const useStudioGrayCanvas = (record: Pick<ReskinRunRecord, 'pipelineVersion' | 'partMode'>): boolean => (
  record.pipelineVersion === 2
);
export const isMannequinPoseRequest = (
  record: Pick<ReskinRunRecord, 'pipelineVersion' | 'requests'>,
  poseIndex: number | null | undefined,
): boolean => {
  if (record.pipelineVersion === 2) return true;
  const req = poseIndex != null ? record.requests[poseIndex] : undefined;
  if (req?.mannequinPose) return true;
  const prompt = req?.finalPrompt;
  return Boolean(prompt && (prompt.includes('anatomical mannequin') || prompt.includes('解剖骨骼人偶')));
};
export const pickRunBackground = (record: Pick<ReskinRunRecord, 'pipelineVersion' | 'partMode'>, images: readonly RgbaImage[]): string => (
  useStudioGrayCanvas(record) ? pickStudioGrayBackground(images) : pickBackgroundColor([...images])
);
export const isDualDomainWaveActive = (record: ReskinRunRecord, waveGroup = activeCompletedGroup(record)): boolean => Boolean(
  record.pipelineVersion === 2
  && record.dualDomain
  && record.dualDomain.waveGroup === waveGroup
  && record.requests.some((request) => request.kind === 'sheet' && request.group === waveGroup && Boolean(request.dualDomainKind)),
);
export const isKnownRunRegion = (record: ReskinRunRecord, prepared: PreparedReskin, regionName: string): boolean => (
  prepared.originals.has(regionName) || regionName in record.picks
);
export const sheetPlansOf = (record: ReskinRunRecord) => {
  const group = activeCompletedGroup(record);
  return record.requests.filter((request) => request.kind === 'sheet' && request.group === group).map((request) => request.plan);
};
export const isRedrawn = (part: { lane: string }) => part.lane === 'character' || part.lane === 'weapon';
export const newRequest = (kind: ReskinRequest['kind'], group: number, plan: SheetPlan, note: string): ReskinRequest => ({
  kind, group, plan, note, operationId: null, finalPrompt: null, status: 'pending', errorCode: null, suspects: [], aspectMismatch: false,
});

const CUSTOM_RESKIN_PROFILES = new Set([
  'openai.images.edit.v1',
  'gemini.generate-content-image.v1beta',
  'dmx.seedream.responses-image.v1',
  'dmx.wan.responses-image.v1',
]);

export function isReskinModel(
  choice: { remoteModelId?: string; bindingId?: string; operationProfileId?: string; providerProfileId?: string } | null | undefined,
): boolean {
  if (
    choice?.remoteModelId?.trim() &&
    (choice.providerProfileId === IDRAW_PROVIDER_PROFILE_ID || choice.operationProfileId?.startsWith('idraw.'))
  ) {
    return true;
  }
  if (reskinModelIssue(choice?.remoteModelId ?? '') === null) return true;
  return Boolean(
    choice?.remoteModelId?.trim() &&
    choice?.bindingId?.startsWith('dmx-custom-') &&
    choice?.operationProfileId &&
    CUSTOM_RESKIN_PROFILES.has(choice.operationProfileId),
  );
}

/** The template's pages are small enough for a sharp output. */
export function templateCanBeSharp(template: StaticTemplate): boolean {
  return canBeSharp(template.runtimeSets[0].pages.map((page) => { const file = template.files.find((entry) => entry.relativePath === page.relativePath); return { width: file?.width ?? Infinity, height: file?.height ?? Infinity }; }));
}

/** A weapon, companion, part, design sheet or pose image picture: the same checks as the character picture, reported as that picture's own. */
export async function normalizePicture(file: Blob, kind: 'WEAPON' | 'COMPANION' | 'PART' | 'DESIGN' | 'POSE'): Promise<Blob> {
  try { return await normalizeReferenceImage(file); }
  catch (error) { throw new Error(errorCode(error).replace('RESKIN_REFERENCE_', `RESKIN_${kind}_REFERENCE_`)); }
}

/** A part picture the user made (上传替换): the same checks as the character picture, up to MAX_UPLOAD_SIDE, reported as an upload's own. */
export async function normalizeUpload(file: Blob): Promise<Blob> {
  try { return await normalizeReferenceImage(file, MAX_UPLOAD_SIDE); }
  catch (error) { throw new Error(errorCode(error).replace('RESKIN_REFERENCE_', 'RESKIN_UPLOAD_')); }
}

/** PNG copy of the user's picture, long side ≤ `maxSide`; rejects files over 20 MB, and anything that is not a readable picture. */
export async function normalizeReferenceImage(file: Blob, maxSide = MAX_REFERENCE_SIDE): Promise<Blob> {
  if (file.size > MAX_REFERENCE_BYTES) throw new Error('RESKIN_REFERENCE_TOO_LARGE');
  const read = async (options?: Parameters<typeof prepareImageInput>[2]) => {
    try { return await prepareImageInput(file, 'reference', options); } catch { throw new Error('RESKIN_REFERENCE_UNREADABLE'); }
  };
  const first = await read();
  const { width, height } = first.originalSize, long = Math.max(width, height);
  if (long > maxSide) {
    const copySize = { width: Math.max(1, Math.round((width * maxSide) / long)), height: Math.max(1, Math.round((height * maxSide) / long)) };
    const resized = await read({ copySize });
    if (resized.kind !== 'ready') throw new Error('RESKIN_REFERENCE_UNREADABLE');
    return resized.working.png;
  }
  if (first.kind !== 'ready') throw new Error('RESKIN_REFERENCE_UNREADABLE');
  return first.working.png;
}

export async function decodeResult(blob: Blob): Promise<RgbaImage> {
  try { return decodePng(await bytesOf(blob)); }
  catch {
    const prepared = await prepareImageInput(blob, 'result.png');
    if (prepared.kind !== 'ready') throw new Error('RESKIN_RESULT_UNREADABLE');
    return decodePng(await bytesOf(prepared.working.png));
  }
}

export function randomRunId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const namedAfter = (template: StaticTemplate) => (template.custom ? { templateName: template.custom.name } : {});

export function buildReferenceThumbBlob(decoded: RgbaImage): Blob {
  const long = Math.max(decoded.width, decoded.height);
  if (long <= REFERENCE_THUMB_MAX_SIDE) return pngBlob(decoded);
  const scale = REFERENCE_THUMB_MAX_SIDE / long;
  const width = Math.max(1, Math.round(decoded.width * scale));
  const height = Math.max(1, Math.round(decoded.height * scale));
  return pngBlob(resizeRgba(decoded, width, height));
}

export function normalizeSkinName(value: string | null | undefined): string | undefined {
  const trimmed = (value ?? '').trim().slice(0, 60);
  return trimmed || undefined;
}

export const outcomeKnown = (error: unknown) => Boolean(error && typeof error === 'object' && 'outcomeKnown' in error && error.outcomeKnown === true);
export const isRateLimitedCode = (code: string | null | undefined) => Boolean(code && (/provider-http-(?:status-)?429(?:-|$)/u.test(code) || code === 'RATE_LIMITED'));
