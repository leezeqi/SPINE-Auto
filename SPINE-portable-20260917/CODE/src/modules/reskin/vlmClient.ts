// Browser client for `/api/provider/vlm-choices` and `/api/provider/vlm-analyze`.
// Syncs API Settings credentials to the local Host session first, then sends rendered guide / part sheets
// for 1-click VLM-assisted template calibration, Step 2 Pose Master cross-structure audit, or
// pre-generation VLM prompt review & optimization.

import { syncApiSettingsToHost } from '../component-editor/generationModelChoices';
import { encodeBrowserRgbaPng } from '../image-processing/browserPngCodec';
import {
  normalizeVlmCalibrationPatch,
  type CalibrationContactPartItem,
} from './core/calibrationSheet.ts';
import type { PoseVisualAudit, RgbaImage } from './core/contracts.ts';
import type { VlmRigCalibrationPatch } from './core/rigProfiler.ts';
import {
  sanitizeAndEnforceSlotAlignment,
  type SlotAlignmentPlan,
  type TemplateAlignmentSlotDescriptor,
} from './core/slotAlignment.ts';
import {
  promptReviewSignature,
  type VlmPromptReviewContext,
  type VlmPromptReviewVerdict,
} from './promptReview.ts';

export type VlmModelChoice = {
  id: string;
  label: string;
  providerId: string;
  providerName: string;
  localModelId: string;
  remoteModelId: string;
  operationProfileId: string;
  authStrategy: string;
  credentialConfigured: boolean;
  activeForTools: boolean;
};

export type VlmCrossStructureAudit = {
  hasBackHair: boolean;
  hasCapeOrWings: boolean;
  ribbonCount: number;
  lowerGarmentKind: 'one_piece_skirt' | 'split_pants' | 'robe_hem';
  wideSleeves: boolean;
  poseConsistent: boolean;
  notes: string;
};

export type EncodedVlmThumbnail = {
  fingerprint: string;
  pngBase64: string;
};

export type VlmPromptReviewResponse =
  | { ok: true; verdict: VlmPromptReviewVerdict; modelId: string; modelLabel: string; fromCache?: boolean }
  | { ok: false; code: string; httpStatus?: number };

export type VlmPoseResultAuditResponse =
  | { ok: true; audit: PoseVisualAudit; modelId: string; modelLabel: string; fromCache?: boolean }
  | { ok: false; code: string; httpStatus?: number };

const VLM_THUMB_MAX_SIDE = 640;
const MAX_REVIEW_CACHE_ENTRIES = 120;
const MAX_SESSION_REVIEW_CACHE_ENTRIES = 60;
const VLM_PROMPT_REVIEW_SESSION_CACHE_KEY = 'spine.reskin.vlmPromptReviewCache.v1';
const blobThumbCache = new WeakMap<Blob, Promise<EncodedVlmThumbnail | null>>();
let blobSeq = 0;
const blobFallbackIds = new WeakMap<Blob, string>();
const promptReviewCache = new Map<string, { verdict: VlmPromptReviewVerdict; modelId: string; modelLabel: string }>();
let promptReviewCacheHydrated = false;
const poseResultAuditCache = new Map<string, { audit: PoseVisualAudit; modelId: string; modelLabel: string }>();

function hydratePromptReviewCacheFromSession(): void {
  if (promptReviewCacheHydrated) return;
  promptReviewCacheHydrated = true;
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const raw = window.sessionStorage.getItem(VLM_PROMPT_REVIEW_SESSION_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    for (const pair of parsed) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const [key, val] = pair;
      if (typeof key !== 'string' || !val || typeof val !== 'object') continue;
      const entry = val as { verdict?: VlmPromptReviewVerdict; modelId?: unknown; modelLabel?: unknown };
      if (!entry.verdict || (entry.verdict.status !== 'pass' && entry.verdict.status !== 'optimized')) continue;
      promptReviewCache.set(key, {
        verdict: entry.verdict,
        modelId: typeof entry.modelId === 'string' ? entry.modelId : '',
        modelLabel: typeof entry.modelLabel === 'string' ? entry.modelLabel : '',
      });
    }
  } catch {
    // Ignore corrupt or unavailable sessionStorage
  }
}

function persistPromptReviewCacheToSession(): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const entries = [...promptReviewCache.entries()].slice(-MAX_SESSION_REVIEW_CACHE_ENTRIES);
    window.sessionStorage.setItem(VLM_PROMPT_REVIEW_SESSION_CACHE_KEY, JSON.stringify(entries));
  } catch {
    // Ignore storage quota errors
  }
}

const VLM_AUTO_REVIEW_STORAGE_KEY = 'spine.reskin.vlmPromptAutoReview';
const VLM_SELECTED_MODEL_STORAGE_KEY = 'spine.reskin.vlmPromptModelId';

export function readVlmAutoReviewEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(VLM_AUTO_REVIEW_STORAGE_KEY);
    return raw === null ? true : raw !== '0' && raw !== 'false';
  } catch {
    return true;
  }
}

export function writeVlmAutoReviewEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VLM_AUTO_REVIEW_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage quota errors
  }
}

export function readPreferredVlmModelId(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(VLM_SELECTED_MODEL_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function writePreferredVlmModelId(modelId: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (modelId) window.localStorage.setItem(VLM_SELECTED_MODEL_STORAGE_KEY, modelId);
    else window.localStorage.removeItem(VLM_SELECTED_MODEL_STORAGE_KEY);
  } catch {
    // Ignore storage quota errors
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function quickBytesFingerprint(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const step = Math.max(1, Math.floor(bytes.length / 4096));
  for (let i = 0; i < bytes.length; i += step) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[bytes.length - 1 - i];
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${bytes.length}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
}

function fallbackBlobId(blob: Blob): string {
  let existing = blobFallbackIds.get(blob);
  if (!existing) {
    blobSeq += 1;
    existing = `blob-${blobSeq}-${blob.size}-${blob.type}`;
    blobFallbackIds.set(blob, existing);
  }
  return existing;
}

/**
 * Downscales a browser `Blob` (PNG/JPEG/WebP) to a compact `<= 640px` PNG base64 string for fast VLM upload.
 * Cached per `Blob` instance via `WeakMap` so switching tabs or typing notes never re-encodes pixels.
 */
export function encodeBlobForVlm(blob: Blob, maxSide = VLM_THUMB_MAX_SIDE): Promise<EncodedVlmThumbnail | null> {
  const cached = blobThumbCache.get(blob);
  if (cached) return cached;
  const task = (async (): Promise<EncodedVlmThumbnail | null> => {
    if (typeof document === 'undefined') return null;
    try {
      const rawBytes = new Uint8Array(await blob.arrayBuffer());
      const fingerprint = quickBytesFingerprint(rawBytes);
      if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(blob);
        try {
          const scale = Math.min(1, maxSide / Math.max(1, bitmap.width, bitmap.height));
          const width = Math.max(1, Math.round(bitmap.width * scale));
          const height = Math.max(1, Math.round(bitmap.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) return null;
          ctx.drawImage(bitmap, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/png');
          const prefix = 'data:image/png;base64,';
          const pngBase64 = dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : '';
          return pngBase64 ? { fingerprint, pngBase64 } : null;
        } finally {
          bitmap.close();
        }
      }
      if (blob.type === 'image/png' && rawBytes.length > 0 && rawBytes.length <= 4 * 1024 * 1024) {
        return { fingerprint: fingerprint || fallbackBlobId(blob), pngBase64: toBase64(rawBytes) };
      }
      return null;
    } catch {
      return null;
    }
  })();
  blobThumbCache.set(blob, task);
  return task;
}

export function encodeImageBase64(image: RgbaImage): string {
  const png = encodeBrowserRgbaPng({
    width: image.width,
    height: image.height,
    rgba: new Uint8ClampedArray(image.rgba),
  });
  return toBase64(png);
}

export async function listVlmModelChoices(options?: { forceSync?: boolean }): Promise<VlmModelChoice[]> {
  try {
    if (options?.forceSync) {
      await syncApiSettingsToHost();
    }
    let res = await fetch('/api/provider/vlm-choices', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    let payload = res.ok
      ? (await res.json().catch(() => null) as { ok?: boolean; choices?: VlmModelChoice[] } | null)
      : null;
    let configured = Array.isArray(payload?.choices) ? payload!.choices!.filter((c) => c.credentialConfigured) : [];
    // Only synchronize browser vault to Host if session had not received VLM config yet (avoids credential-event loops & Web Lock contention).
    if (!options?.forceSync && (!res.ok || configured.length === 0)) {
      await syncApiSettingsToHost();
      res = await fetch('/api/provider/vlm-choices', {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      payload = res.ok
        ? (await res.json().catch(() => null) as { ok?: boolean; choices?: VlmModelChoice[] } | null)
        : null;
      configured = Array.isArray(payload?.choices) ? payload!.choices!.filter((c) => c.credentialConfigured) : [];
    }
    return configured;
  } catch {
    return [];
  }
}

export async function requestVlmTemplateCalibration(input: {
  modelId?: string;
  poseGuideImage: RgbaImage;
  viewStripImage?: RgbaImage | null;
  viewGroupsSummary?: Array<{ tag: string; viewGroupId: string; view: string; animation: string; timeSeconds: number; partCount: number }>;
  contactSheetImages?: RgbaImage[];
  partsSummary: Array<CalibrationContactPartItem | { regionName: string; kind: string; anatomyRole: string; label: string }>;
  validRegionNames?: Iterable<string>;
}): Promise<{ ok: true; patch: VlmRigCalibrationPatch; modelLabel: string } | { ok: false; code: string }> {
  try {
    await syncApiSettingsToHost();
    const maxContact = input.viewStripImage ? 4 : 5;
    const contactSheets = (input.contactSheetImages ?? []).slice(0, maxContact);
    const images: Array<{ label: string; pngBase64: string }> = [
      { label: 'idle-pose', pngBase64: encodeImageBase64(input.poseGuideImage) },
      ...(input.viewStripImage
        ? [{ label: 'template-view-groups-strip（模板多视角关键帧 V1..VN）', pngBase64: encodeImageBase64(input.viewStripImage) }]
        : []),
      ...contactSheets.map((sheet, idx) => ({
        label: `parts-contact-sheet-${idx + 1}`,
        pngBase64: encodeImageBase64(sheet),
      })),
    ];
    const res = await fetch('/api/provider/vlm-analyze', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(input.modelId ? { modelId: input.modelId } : {}),
        task: 'template-rig-calibration',
        images,
        context: {
          hasContactSheets: contactSheets.length > 0,
          contactSheetCount: contactSheets.length,
          hasViewStrip: Boolean(input.viewStripImage),
          viewGroups: input.viewGroupsSummary ?? [],
          parts: input.partsSummary,
        },
      }),
    });
    const body = await res.json().catch(() => null) as { ok?: boolean; code?: string; modelLabel?: string; data?: unknown } | null;
    if (!res.ok || !body?.ok || !body.data) {
      return { ok: false, code: body?.code ?? `HTTP_${res.status}` };
    }
    const taggedItems = input.partsSummary.filter(
      (item): item is CalibrationContactPartItem => typeof (item as { tag?: unknown }).tag === 'string',
    );
    const patch = normalizeVlmCalibrationPatch(
      body.data,
      taggedItems,
      input.validRegionNames,
      (input.viewGroupsSummary ?? []).map((v) => ({ tag: v.tag, viewGroupId: v.viewGroupId })),
    );
    return { ok: true, patch, modelLabel: body.modelLabel ?? '' };
  } catch {
    return { ok: false, code: 'VLM_OFFLINE' };
  }
}

export async function requestVlmSlotAlignment(input: {
  modelId?: string;
  targetPoseImage: RgbaImage;
  designImage?: RgbaImage | null;
  templateGuideImage?: RgbaImage | null;
  templateViewStripImage?: RgbaImage | null;
  slots: readonly TemplateAlignmentSlotDescriptor[];
  userPrompt?: string;
  hasWeaponReference?: boolean;
  poseIndex?: number | null;
  baselineOmitted?: Iterable<string>;
  userRegionOverrides?: Readonly<Record<string, 'keep' | 'omit'>>;
}): Promise<{ ok: true; plan: SlotAlignmentPlan; modelLabel: string } | { ok: false; code: string }> {
  try {
    await syncApiSettingsToHost();
    const images: Array<{ label: string; pngBase64: string }> = [
      { label: 'target-skin-pose（新皮肤同姿势图）', pngBase64: encodeImageBase64(input.targetPoseImage) },
    ];
    if (input.designImage) {
      images.push({ label: 'target-skin-design（新皮肤三视图设定图）', pngBase64: encodeImageBase64(input.designImage) });
    }
    if (input.templateGuideImage) {
      images.push({ label: 'template-idle-guide（原模板组装待机图）', pngBase64: encodeImageBase64(input.templateGuideImage) });
    }
    if (input.templateViewStripImage) {
      images.push({ label: 'template-view-groups-strip（原模板多视角关键帧 V1..VN，用于核查背面与侧面部件变化）', pngBase64: encodeImageBase64(input.templateViewStripImage) });
    }

    const compactSlots = input.slots.map((s) => ({
      regionName: s.regionName,
      label: s.label,
      chineseLabel: s.chineseLabel,
      kind: s.kind,
      anatomyRole: s.anatomyRole,
      boneName: s.boneName,
      idleActive: s.idleActive,
      canOmit: s.canOmit,
      ...(s.view ? { view: s.view } : {}),
      ...(s.viewGroupId ? { viewGroupId: s.viewGroupId } : {}),
      ...(s.structureFamily ? { structureFamily: s.structureFamily } : {}),
      ...(s.screenSide ? { screenSide: s.screenSide } : {}),
      ...(s.handGripRole ? { handGripRole: s.handGripRole } : {}),
      ...(s.handPartnerRegions?.length ? { handPartnerRegions: s.handPartnerRegions } : {}),
    }));

    const sendReq = () => fetch('/api/provider/vlm-analyze', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(input.modelId ? { modelId: input.modelId } : {}),
        task: 'slot-topology-alignment',
        images,
        context: {
          attachedImages: images.map((img) => img.label),
          userPrompt: input.userPrompt ?? '',
          hasWeaponReference: Boolean(input.hasWeaponReference),
          slots: compactSlots,
        },
      }),
    });

    let res = await sendReq();
    let body = await res.json().catch(() => null) as {
      ok?: boolean;
      code?: string;
      modelLabel?: string;
      data?: Record<string, unknown>;
    } | null;
    if (res.status === 401 || body?.code === 'VLM_NOT_CONFIGURED' || body?.code === 'VLM_CREDENTIAL_REQUIRED') {
      await syncApiSettingsToHost();
      res = await sendReq();
      body = await res.json().catch(() => null);
    }
    if (!res.ok || !body?.ok || !body.data) {
      return { ok: false, code: body?.code ?? `HTTP_${res.status}` };
    }
    const rawMerged: Record<string, unknown> = {
      ...body.data,
      source: 'vlm',
      ...(input.userRegionOverrides ? { userRegionOverrides: input.userRegionOverrides } : {}),
    };
    const plan = sanitizeAndEnforceSlotAlignment(rawMerged, input.slots, {
      poseIndex: input.poseIndex ?? null,
      defaultSource: 'vlm',
      modelLabel: body.modelLabel ?? '',
      baselineOmitted: input.baselineOmitted,
    });
    return { ok: true, plan, modelLabel: body.modelLabel ?? '' };
  } catch {
    return { ok: false, code: 'VLM_OFFLINE' };
  }
}

export async function requestVlmCrossStructureAudit(input: {
  modelId?: string;
  designImage?: RgbaImage | null;
  poseMasterImage: RgbaImage;
  templateSummary: Record<string, unknown>;
}): Promise<{ ok: true; audit: VlmCrossStructureAudit; modelLabel: string } | { ok: false; code: string }> {
  try {
    await syncApiSettingsToHost();
    const images: Array<{ label: string; pngBase64: string }> = [];
    if (input.designImage) {
      images.push({ label: 'design-3view', pngBase64: encodeImageBase64(input.designImage) });
    }
    images.push({ label: 'pose-master', pngBase64: encodeImageBase64(input.poseMasterImage) });
    const res = await fetch('/api/provider/vlm-analyze', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(input.modelId ? { modelId: input.modelId } : {}),
        task: 'pose-cross-structure-audit',
        images,
        context: input.templateSummary,
      }),
    });
    const body = await res.json().catch(() => null) as { ok?: boolean; code?: string; modelLabel?: string; data?: VlmCrossStructureAudit } | null;
    if (!res.ok || !body?.ok || !body.data) {
      return { ok: false, code: body?.code ?? `HTTP_${res.status}` };
    }
    return { ok: true, audit: body.data, modelLabel: body.modelLabel ?? '' };
  } catch {
    return { ok: false, code: 'VLM_OFFLINE' };
  }
}

export async function requestVlmPromptReview(input: {
  modelId?: string;
  slotKey: string;
  images: Array<{ label: string; blob: Blob }>;
  context: Omit<VlmPromptReviewContext, 'attachedImages'>;
  bypassCache?: boolean;
  signal?: AbortSignal;
}): Promise<VlmPromptReviewResponse> {
  if (!input.images.length) {
    return { ok: false, code: 'VLM_NO_IMAGES' };
  }
  const encoded: Array<{ label: string; pngBase64: string; fingerprint: string }> = [];
  for (const item of input.images.slice(0, 6)) {
    if (input.signal?.aborted) return { ok: false, code: 'VLM_ABORTED' };
    const thumb = await encodeBlobForVlm(item.blob);
    if (thumb) {
      encoded.push({ label: item.label, pngBase64: thumb.pngBase64, fingerprint: thumb.fingerprint });
    }
  }
  if (!encoded.length) {
    return { ok: false, code: 'VLM_IMAGE_ENCODE_FAILED' };
  }

  const cacheKey = promptReviewSignature({
    modelId: input.modelId ?? '',
    outputKind: input.context.outputKind,
    slotKey: input.slotKey,
    originalPrompt: input.context.originalPrompt,
    imageFingerprints: encoded.map((e) => e.fingerprint),
  });

  hydratePromptReviewCacheFromSession();

  if (!input.bypassCache) {
    const hit = promptReviewCache.get(cacheKey);
    if (hit) {
      return { ok: true, ...hit, fromCache: true };
    }
  }

  try {
    if (input.signal?.aborted) return { ok: false, code: 'VLM_ABORTED' };
    const fullContext: VlmPromptReviewContext = {
      ...input.context,
      attachedImages: encoded.map((e) => ({ label: e.label })),
    };
    const requestPayload = JSON.stringify({
      ...(input.modelId ? { modelId: input.modelId } : {}),
      task: 'prompt-review-optimize',
      images: encoded.map(({ label, pngBase64 }) => ({ label, pngBase64 })),
      context: fullContext,
    });
    const sendAnalyze = () => fetch('/api/provider/vlm-analyze', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      signal: input.signal,
      body: requestPayload,
    });

    let res = await sendAnalyze();
    let body = await res.json().catch(() => null) as {
      ok?: boolean;
      code?: string;
      httpStatus?: number;
      modelId?: string;
      modelLabel?: string;
      data?: VlmPromptReviewVerdict;
    } | null;

    if (
      !input.signal?.aborted
      && (res.status === 401 || body?.code === 'VLM_NOT_CONFIGURED' || body?.code === 'VLM_CREDENTIAL_REQUIRED')
    ) {
      await syncApiSettingsToHost();
      if (input.signal?.aborted) return { ok: false, code: 'VLM_ABORTED' };
      res = await sendAnalyze();
      body = await res.json().catch(() => null);
    }

    if (!res.ok || !body?.ok || !body.data) {
      return { ok: false, code: body?.code ?? `HTTP_${res.status}`, httpStatus: body?.httpStatus };
    }
    const entry = {
      verdict: body.data,
      modelId: body.modelId ?? '',
      modelLabel: body.modelLabel ?? '',
    };
    if (promptReviewCache.size >= MAX_REVIEW_CACHE_ENTRIES) {
      const oldestKey = promptReviewCache.keys().next().value;
      if (oldestKey !== undefined) promptReviewCache.delete(oldestKey);
    }
    promptReviewCache.set(cacheKey, entry);
    persistPromptReviewCacheToSession();
    return { ok: true, ...entry };
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'AbortError' || input.signal?.aborted) {
      return { ok: false, code: 'VLM_ABORTED' };
    }
    return { ok: false, code: 'VLM_OFFLINE' };
  }
}

export async function requestVlmPoseResultAudit(input: {
  modelId?: string;
  templateGuideBlob: Blob;
  targetCharacterBlob: Blob;
  generatedPoseBlob: Blob;
  userPrompt?: string;
  hasWeaponReference?: boolean;
  bypassCache?: boolean;
  signal?: AbortSignal;
}): Promise<VlmPoseResultAuditResponse> {
  if (input.signal?.aborted) return { ok: false, code: 'VLM_ABORTED' };
  const [tplThumb, targetThumb, genThumb] = await Promise.all([
    encodeBlobForVlm(input.templateGuideBlob),
    encodeBlobForVlm(input.targetCharacterBlob),
    encodeBlobForVlm(input.generatedPoseBlob),
  ]);
  if (input.signal?.aborted) return { ok: false, code: 'VLM_ABORTED' };
  if (!tplThumb || !targetThumb || !genThumb) {
    return { ok: false, code: 'VLM_IMAGE_ENCODE_FAILED' };
  }

  const cacheKey = [
    input.modelId ?? 'auto',
    tplThumb.fingerprint,
    targetThumb.fingerprint,
    genThumb.fingerprint,
    (input.userPrompt ?? '').trim(),
    input.hasWeaponReference ? '1' : '0',
  ].join('|');

  if (!input.bypassCache) {
    const hit = poseResultAuditCache.get(cacheKey);
    if (hit) {
      return { ok: true, ...hit, fromCache: true };
    }
  }

  try {
    const payload = JSON.stringify({
      ...(input.modelId ? { modelId: input.modelId } : {}),
      task: 'pose-result-audit',
      images: [
        { label: '图1：原模板待机图（用于对照是否发生模板服饰/盔甲/五官串穿）', pngBase64: tplThumb.pngBase64 },
        { label: '图2：目标角色设定图或参考图（目标角色外貌真值）', pngBase64: targetThumb.pngBase64 },
        { label: '图3：刚生成的同姿势成图（待验收结果）', pngBase64: genThumb.pngBase64 },
      ],
      context: {
        userPrompt: input.userPrompt ?? '',
        hasWeaponReference: Boolean(input.hasWeaponReference),
      },
    });
    const sendAnalyze = () => fetch('/api/provider/vlm-analyze', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      signal: input.signal,
      body: payload,
    });

    let res = await sendAnalyze();
    let body = await res.json().catch(() => null) as {
      ok?: boolean;
      code?: string;
      httpStatus?: number;
      modelId?: string;
      modelLabel?: string;
      data?: PoseVisualAudit;
    } | null;

    if (
      !input.signal?.aborted
      && (res.status === 401 || body?.code === 'VLM_NOT_CONFIGURED' || body?.code === 'VLM_CREDENTIAL_REQUIRED')
    ) {
      await syncApiSettingsToHost();
      if (input.signal?.aborted) return { ok: false, code: 'VLM_ABORTED' };
      res = await sendAnalyze();
      body = await res.json().catch(() => null);
    }

    if (!res.ok || !body?.ok || !body.data) {
      return { ok: false, code: body?.code ?? `HTTP_${res.status}`, httpStatus: body?.httpStatus };
    }

    const modelLabel = body.modelLabel ?? '';
    const audit: PoseVisualAudit = {
      ...body.data,
      modelLabel,
      auditedAt: new Date().toISOString(),
    };
    const entry = {
      audit,
      modelId: body.modelId ?? '',
      modelLabel,
    };
    if (poseResultAuditCache.size >= MAX_REVIEW_CACHE_ENTRIES) {
      const oldestKey = poseResultAuditCache.keys().next().value;
      if (oldestKey !== undefined) poseResultAuditCache.delete(oldestKey);
    }
    poseResultAuditCache.set(cacheKey, entry);
    return { ok: true, ...entry };
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'AbortError' || input.signal?.aborted) {
      return { ok: false, code: 'VLM_ABORTED' };
    }
    return { ok: false, code: 'VLM_OFFLINE' };
  }
}
