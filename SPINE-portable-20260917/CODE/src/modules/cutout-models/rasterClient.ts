import { decodeBrowserRgbaPng, encodeBrowserRgbaPng } from '../image-processing/browserPngCodec';
import type { Raster } from '../cutout-processing/types';
import { runCutoutInference } from './client';
import type { CutoutModelId, CutoutModelParameters } from './contracts';

export type RunModelRasterResult = {
  raster: Raster;
  outputSha256: `sha256-${string}`;
  actualDevice: 'cpu' | 'cuda' | 'vulkan';
  stages: readonly string[];
  durationMs: number;
};

export async function runModelRaster(input: {
  modelId: CutoutModelId;
  sourceKey: string;
  source: Raster;
  parameters: CutoutModelParameters;
}, signal?: AbortSignal): Promise<RunModelRasterResult> {
  validateRaster(input.source);
  const png = encodeBrowserRgbaPng(input.source);
  const sourceSha256 = await sha256(png);
  const requestId = crypto.randomUUID();
  const result = await runCutoutInference({
    schemaVersion: 'cutout-inference-request-1',
    requestId,
    modelId: input.modelId,
    source: { sourceKey: input.sourceKey, mediaType: 'image/png', bytesBase64: toBase64(png), sha256: sourceSha256 },
    parameters: input.parameters,
  }, signal);
  if (result.requestId !== requestId || result.modelId !== input.modelId || result.sourceKey !== input.sourceKey || result.sourceSha256 !== sourceSha256 || result.output.pixelFormat !== 'straight-alpha-rgba8') {
    throw new Error('本地模型响应身份或像素契约不匹配。');
  }
  const outputBytes = fromBase64(result.output.bytesBase64);
  if (await sha256(outputBytes) !== result.output.sha256) throw new Error('本地模型输出 SHA-256 校验失败。');
  const decoded = decodeBrowserRgbaPng(outputBytes);
  if (decoded.width !== input.source.width || decoded.height !== input.source.height || decoded.width !== result.output.width || decoded.height !== result.output.height || decoded.rgba.length !== input.source.rgba.length) {
    throw new Error('本地模型没有返回原尺寸 RGBA。');
  }
  return { raster: decoded, outputSha256: result.output.sha256, actualDevice: result.execution.actualDevice, stages: result.execution.stages, durationMs: result.execution.durationMs };
}

function validateRaster(raster: Raster): void {
  if (!Number.isInteger(raster.width) || !Number.isInteger(raster.height) || raster.width < 1 || raster.height < 1 || raster.width * raster.height > 16_000_000 || !(raster.rgba instanceof Uint8ClampedArray) || raster.rgba.length !== raster.width * raster.height * 4) {
    throw new Error('待推理工作图必须是 1–16,000,000 像素的完整 RGBA。');
  }
}

async function sha256(bytes: Uint8Array): Promise<`sha256-${string}`> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource));
  return `sha256-${Array.from(digest, (value) => value.toString(16).padStart(2, '0')).join('')}`;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(value)) throw new Error('本地模型输出 Base64 无效。');
  const binary = atob(value);
  const output = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) output[index] = binary.charCodeAt(index);
  return output;
}
