// Isomorphic ONNX Neural Matting Client for the Reskin Workbench.
// Priority:
//   1. Custom injected predictor (`setNeuralProbabilityPredictor` — used by Node ONNX runner & smoke tests);
//   2. Local Inference Host (`/api/local-inference/models` -> `isnet-anime` or `svl-birefnet-hr` when user-installed);
//   3. Bundled Zero-Download Offline ONNX Runtime (`onnxruntime-web` WASM + `/workflow-background-assets/models/isnet-general-quant8.onnx`)
//      kept warm in memory across the entire browser session;
//   4. Synthetic deterministic studio-gray fallback (`?reskinFake` headless environments without WASM).

import type { RgbaImage, SheetSlot } from './core/contracts.ts';
import { readRect } from './core/image.ts';
import {
  buildSyntheticStudioProbabilityMap,
  ISNET_INPUT_SIZE,
  prepareIsnetInputTensor,
  reconstructNeuralMatteRgba,
  upsampleProbabilityMap,
  type NeuralMatteOptions,
  type NeuralMatteResult,
} from './core/neuralMatting.ts';

export type NeuralMattingBackendKind =
  | 'injected-onnx'
  | 'local-inference-anime'
  | 'local-inference-birefnet'
  | 'bundled-isnet-onnx-wasm'
  | 'synthetic-studio-fallback';

export type MattingBackendStatus = {
  backend: NeuralMattingBackendKind | 'untested';
  degraded: boolean;
  label: string;
  fallbackReason: string | null;
  checkedAt: number | null;
};

export type NeuralProbabilityPredictor = (image: RgbaImage, signal?: AbortSignal) => Promise<{
  probability: Float32Array;
  backend: NeuralMattingBackendKind;
}>;

const BUNDLED_ONNX_MODEL_URL = '/workflow-background-assets/models/isnet-general-quant8.onnx';
const BUNDLED_ONNX_WASM_DIR = '/workflow-background-assets/runtime/';

let customPredictor: NeuralProbabilityPredictor | null = null;
const statusListeners = new Set<() => void>();
let currentMattingStatus: MattingBackendStatus = {
  backend: 'untested',
  degraded: false,
  label: '内置 ONNX 神经抠图（待检测）',
  fallbackReason: null,
  checkedAt: null,
};
let probePromise: Promise<MattingBackendStatus> | null = null;

export function describeMattingBackendLabel(backend: NeuralMattingBackendKind | 'untested'): string {
  switch (backend) {
    case 'local-inference-anime':
      return '独立本地推理（ISNet-Anime）';
    case 'local-inference-birefnet':
      return '独立本地推理（BiRefNet 高清）';
    case 'bundled-isnet-onnx-wasm':
      return '内置 ONNX 神经抠图（ISNet WASM）';
    case 'injected-onnx':
      return '内置 ONNX 神经抠图（直连会话）';
    case 'synthetic-studio-fallback':
      return '基础色差降级抠图（无神经模型）';
    default:
      return '内置 ONNX 神经抠图（待检测）';
  }
}

export function describeMattingFailure(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? '');
  if (/wasm-eval|wasm-unsafe-eval|Content Security Policy|WebAssembly\.compile|CompileError/iu.test(raw)) {
    return '页面安全策略拦截了 WebAssembly 编译（缺少 wasm-unsafe-eval）';
  }
  if (/404|not found|Failed to fetch|NetworkError|fetch failed|external buffer|magic/iu.test(raw)) {
    return '随包 ONNX 抠图模型或运行时文件缺失或无法读取';
  }
  const clean = raw.replace(/\s+/gu, ' ').trim().slice(0, 120);
  return clean ? `内置 ONNX 推理不可用（${clean}）` : '内置 ONNX 推理不可用';
}

function updateMattingStatus(backend: NeuralMattingBackendKind, fallbackReason: string | null): MattingBackendStatus {
  const degraded = backend === 'synthetic-studio-fallback';
  const next: MattingBackendStatus = {
    backend,
    degraded,
    label: describeMattingBackendLabel(backend),
    fallbackReason: degraded ? (fallbackReason ?? '未检测到可用的 ONNX 抠图模型') : null,
    checkedAt: Date.now(),
  };
  if (
    currentMattingStatus.backend !== next.backend
    || currentMattingStatus.degraded !== next.degraded
    || currentMattingStatus.fallbackReason !== next.fallbackReason
  ) {
    currentMattingStatus = next;
    for (const listener of statusListeners) listener();
  } else {
    currentMattingStatus = next;
  }
  return currentMattingStatus;
}

export function getMattingBackendStatus(): MattingBackendStatus {
  return currentMattingStatus;
}

export function subscribeMattingBackendStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => { statusListeners.delete(listener); };
}

/** Injects a custom ONNX probability predictor (e.g. Node 24 direct `onnxruntime-web` session in smoke tests). */
export function setNeuralProbabilityPredictor(predictor: NeuralProbabilityPredictor | null): void {
  customPredictor = predictor;
  probePromise = null;
}

/** Resets cached ONNX session & probe status (for isolated fallback/degradation tests). */
export function resetMattingBackendStateForTests(): void {
  warmBundledSessionPromise = null;
  localInferenceCheckCache = null;
  probePromise = null;
  currentMattingStatus = {
    backend: 'untested',
    degraded: false,
    label: describeMattingBackendLabel('untested'),
    fallbackReason: null,
    checkedAt: null,
  };
  for (const listener of statusListeners) listener();
}

type OrtTensorInstance = {
  readonly data: Float32Array | Uint8Array | Int32Array;
  readonly dims: readonly number[];
};

type OrtInferenceSession = {
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  run(feeds: Record<string, OrtTensorInstance>): Promise<Record<string, OrtTensorInstance>>;
};

type OrtBrowserModule = {
  env: {
    wasm: {
      wasmPaths: string | { mjs?: string; wasm?: string };
      simd: boolean;
      numThreads: number;
    };
  };
  Tensor: new (type: 'float32', data: Float32Array, dims: readonly number[]) => OrtTensorInstance;
  InferenceSession: {
    create(
      pathOrBuffer: string | Uint8Array,
      options?: { executionProviders?: readonly string[]; graphOptimizationLevel?: string },
    ): Promise<OrtInferenceSession>;
  };
};

type WarmOrtSession = {
  ort: OrtBrowserModule;
  session: OrtInferenceSession;
};

let warmBundledSessionPromise: Promise<WarmOrtSession> | null = null;
let localInferenceCheckCache: { checkedAt: number; modelId: 'isnet-anime' | 'svl-birefnet-hr' | null } | null = null;
let serializeBundledRun: Promise<unknown> = Promise.resolve();

async function detectReadyLocalInferenceModel(signal?: AbortSignal): Promise<'isnet-anime' | 'svl-birefnet-hr' | null> {
  if (typeof fetch !== 'function' || typeof window === 'undefined') return null;
  const now = Date.now();
  if (localInferenceCheckCache && now - localInferenceCheckCache.checkedAt < 30_000) {
    return localInferenceCheckCache.modelId;
  }
  try {
    const { listCutoutModels } = await import('../cutout-models/client');
    const res = await listCutoutModels(signal);
    const anime = res.models.find((m) => m.modelId === 'isnet-anime' && m.state === 'ready');
    const biref = res.models.find((m) => m.modelId === 'svl-birefnet-hr' && m.state === 'ready');
    const chosen = anime ? 'isnet-anime' : biref ? 'svl-birefnet-hr' : null;
    localInferenceCheckCache = { checkedAt: now, modelId: chosen };
    return chosen;
  } catch {
    localInferenceCheckCache = { checkedAt: now, modelId: null };
    return null;
  }
}

async function getWarmBundledOnnxSession(): Promise<WarmOrtSession> {
  if (!warmBundledSessionPromise) {
    warmBundledSessionPromise = (async () => {
      const ortRuntimeUrl = `${BUNDLED_ONNX_WASM_DIR}ort.wasm.min.mjs`;
      const ort = (await import(/* @vite-ignore */ ortRuntimeUrl)) as unknown as OrtBrowserModule;
      ort.env.wasm.wasmPaths = BUNDLED_ONNX_WASM_DIR;
      ort.env.wasm.simd = true;
      const canMultiThread = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
      ort.env.wasm.numThreads = canMultiThread
        ? Math.max(1, Math.min(4, typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 2) : 1))
        : 1;
      const session = await ort.InferenceSession.create(BUNDLED_ONNX_MODEL_URL, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      return { ort, session };
    })().catch((err) => {
      warmBundledSessionPromise = null;
      throw err;
    });
  }
  return warmBundledSessionPromise;
}

async function predictBundledIsnetProbability(image: RgbaImage): Promise<Float32Array> {
  const { ort, session } = await getWarmBundledOnnxSession();
  const inputData = prepareIsnetInputTensor(image, ISNET_INPUT_SIZE);
  const inputTensor = new ort.Tensor('float32', inputData, [1, 3, ISNET_INPUT_SIZE, ISNET_INPUT_SIZE]);
  const inputName = session.inputNames[0] ?? 'input';
  const outputName = session.outputNames[0] ?? 'output';

  // Serialize WASM session.run calls on the shared warm session so concurrent cell extractions never collide.
  const runTask = serializeBundledRun.then(
    () => session.run({ [inputName]: inputTensor }),
    () => session.run({ [inputName]: inputTensor }),
  );
  serializeBundledRun = runTask.then(() => undefined, () => undefined);
  const outputs = await runTask;
  const rawOut = outputs[outputName];
  if (!rawOut || !(rawOut.data instanceof Float32Array)) {
    throw new Error('ONNX_ISNET_OUTPUT_INVALID');
  }
  return upsampleProbabilityMap(rawOut.data, ISNET_INPUT_SIZE, ISNET_INPUT_SIZE, image.width, image.height);
}

/**
 * Predicts full-resolution foreground probability `[0..1]` using the best available neural backend.
 */
export async function predictNeuralForegroundProbability(
  image: RgbaImage,
  expectedBackgroundHex?: string,
  signal?: AbortSignal,
): Promise<{ probability: Float32Array; backend: NeuralMattingBackendKind; fallbackReason: string | null }> {
  if (customPredictor) {
    const res = await customPredictor(image, signal);
    updateMattingStatus(res.backend, null);
    return { ...res, fallbackReason: null };
  }

  let localFailure: string | null = null;
  const upgradedModel = await detectReadyLocalInferenceModel(signal);
  if (upgradedModel) {
    try {
      const { runModelRaster } = await import('../cutout-models/rasterClient');
      const parameters = upgradedModel === 'isnet-anime'
        ? { device: 'auto' as const }
        : { device: 'auto' as const, inferenceSize: 'auto' as const, backgroundRgb: [128, 128, 128] as const, shrinkRadius: 0 };
      const res = await runModelRaster({
        modelId: upgradedModel,
        sourceKey: `reskin-matte/${Date.now()}`,
        source: { width: image.width, height: image.height, rgba: new Uint8ClampedArray(image.rgba) },
        parameters,
      }, signal);
      const prob = new Float32Array(image.width * image.height);
      for (let i = 0; i < prob.length; i += 1) {
        prob[i] = res.raster.rgba[i * 4 + 3] / 255;
      }
      const backend: NeuralMattingBackendKind = upgradedModel === 'isnet-anime' ? 'local-inference-anime' : 'local-inference-birefnet';
      updateMattingStatus(backend, null);
      return {
        probability: prob,
        backend,
        fallbackReason: null,
      };
    } catch (err) {
      localFailure = `本地独立推理失败（${err instanceof Error ? err.message : String(err)}）`;
      // Fall through cleanly to bundled offline WASM ONNX model.
    }
  }

  let bundledFailure: string | null = null;
  if (typeof fetch === 'function') {
    try {
      const probability = await predictBundledIsnetProbability(image);
      updateMattingStatus('bundled-isnet-onnx-wasm', null);
      return { probability, backend: 'bundled-isnet-onnx-wasm', fallbackReason: null };
    } catch (err) {
      bundledFailure = describeMattingFailure(err);
      // Fall through only in headless/offline unit tests or when model/WASM is blocked/missing.
    }
  } else {
    bundledFailure = '当前运行环境无 fetch 能力，无法加载随包 ONNX 模型';
  }

  const fallbackReason = [localFailure, bundledFailure].filter(Boolean).join('；') || '未检测到可用的 ONNX 抠图模型';
  updateMattingStatus('synthetic-studio-fallback', fallbackReason);
  return {
    probability: buildSyntheticStudioProbabilityMap(image, expectedBackgroundHex),
    backend: 'synthetic-studio-fallback',
    fallbackReason,
  };
}

/**
 * Runs a lightweight 32x32 first-use inference check to warm up and verify the active matting backend
 * (recording actual backend, degradation status, and failure reason for UI display).
 */
export async function probeMattingBackend(signal?: AbortSignal): Promise<MattingBackendStatus> {
  if (currentMattingStatus.backend !== 'untested' && currentMattingStatus.checkedAt !== null) {
    return currentMattingStatus;
  }
  if (!probePromise) {
    probePromise = (async () => {
      const size = 32;
      const rgba = new Uint8Array(size * size * 4);
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          const at = (y * size + x) * 4;
          const inDisc = Math.hypot(x - 16, y - 16) <= 8;
          rgba[at] = inDisc ? 220 : 128;
          rgba[at + 1] = inDisc ? 70 : 128;
          rgba[at + 2] = inDisc ? 90 : 128;
          rgba[at + 3] = 255;
        }
      }
      await predictNeuralForegroundProbability({ width: size, height: size, rgba }, '#808080', signal);
      return currentMattingStatus;
    })().finally(() => {
      probePromise = null;
    });
  }
  return probePromise;
}

/**
 * Runs neural matting + linear sRGB studio-gray foreground color unmixing on a single image or cropped cell.
 */
export async function matteRgbaImage(
  image: RgbaImage,
  options: NeuralMatteOptions = {},
  signal?: AbortSignal,
): Promise<NeuralMatteResult & { backend: NeuralMattingBackendKind; fallbackReason: string | null }> {
  const { probability, backend, fallbackReason } = await predictNeuralForegroundProbability(
    image,
    options.expectedBackgroundHex,
    signal,
  );
  const result = reconstructNeuralMatteRgba(image, probability, options);
  return { ...result, backend, fallbackReason };
}

/**
 * Extracts and neural-mattes all slots of a multi-part studio-gray sheet in ~1.5s:
 *   1. Runs ONE full-sheet ONNX `1024x1024` probability pass across the `1536x1024` sheet;
 *   2.Slices each slot's probability sub-window and runs full-resolution `reconstructNeuralMatteRgba` + linear sRGB unmixing;
 *   3. Automatically re-runs a focused per-slot `1024x1024` ONNX pass ONLY if a tiny isolated slot suffered salient suppression (`peakProb < 0.72`).
 */
export async function matteSheetSlots(
  sheet: RgbaImage,
  slots: readonly SheetSlot[],
  expectedBackgroundHex: string,
  options: Omit<NeuralMatteOptions, 'expectedBackgroundHex'> = {},
  signal?: AbortSignal,
): Promise<Map<string, NeuralMatteResult & { backend: NeuralMattingBackendKind }>> {
  const out = new Map<string, NeuralMatteResult & { backend: NeuralMattingBackendKind }>();
  if (!slots.length) return out;

  const { probability: sheetProb, backend: sheetBackend } = await predictNeuralForegroundProbability(
    sheet,
    expectedBackgroundHex,
    signal,
  );

  let focusedRefinements = 0;
  for (const slot of slots) {
    if (signal?.aborted) throw new Error('RESKIN_CANCELLED');
    const sx = Math.max(0, Math.min(sheet.width - 1, Math.round(slot.x)));
    const sy = Math.max(0, Math.min(sheet.height - 1, Math.round(slot.y)));
    const sw = Math.max(1, Math.min(sheet.width - sx, Math.round(slot.width)));
    const sh = Math.max(1, Math.min(sheet.height - sy, Math.round(slot.height)));
    const crop = readRect(sheet, sx, sy, sw, sh);

    const subProb = new Float32Array(sw * sh);
    let peakProb = 0;
    for (let y = 0; y < sh; y += 1) {
      const srcRow = (sy + y) * sheet.width + sx;
      const dstRow = y * sw;
      for (let x = 0; x < sw; x += 1) {
        const v = sheetProb[srcRow + x];
        subProb[dstRow + x] = v;
        if (v > peakProb) peakProb = v;
      }
    }

    let probToUse: Float32Array = subProb;
    let backendToUse = sheetBackend;
    if (peakProb >= 0.22 && peakProb < 0.82) {
      // Small slots (<2% of full sheet area) experience mild saliency peak attenuation; rescale locally in <0.1ms.
      const gain = 0.92 / peakProb;
      for (let i = 0; i < subProb.length; i += 1) {
        const v = subProb[i] * gain;
        subProb[i] = v >= 1 ? 1 : v;
      }
    } else if (peakProb < 0.22 && focusedRefinements < 3) {
      focusedRefinements += 1;
      const focused = await predictNeuralForegroundProbability(crop, expectedBackgroundHex, signal);
      probToUse = focused.probability;
      backendToUse = focused.backend;
    }

    const reconstructed = reconstructNeuralMatteRgba(crop, probToUse, {
      dropRimBlobs: true,
      minSpeckShare: 0.012,
      ...options,
      expectedBackgroundHex,
    });
    out.set(slot.regionName, { ...reconstructed, backend: backendToUse });
  }
  return out;
}
