import type { CutoutModelId, CutoutModelParameters } from './contracts';

export type CutoutModelRegistration = {
  id: CutoutModelId;
  displayName: string;
  modelName: string;
  modelVersion: string;
  adapterVersion: string;
  role: 'background-removal' | 'green-blue-refinement' | 'pre-smoothing';
  supportedDevices: readonly ('cpu' | 'cuda' | 'vulkan')[];
  output: 'straight-alpha-rgba8';
  importAssets: readonly { id: string; fileName: string; sha256: `sha256-${string}` }[];
  defaultParameters: CutoutModelParameters;
  rerunBoundary: Readonly<Record<string, 'network' | 'matting' | 'rgba-reconstruction' | 'refinement' | 'preprocess'>>;
};

export const CUTOUT_MODEL_REGISTRY: readonly CutoutModelRegistration[] = [
  {
    id: 'isnet-anime', displayName: '动漫主体分割', modelName: 'ISNet Anime',
    modelVersion: 'rembg-v0.0.0/f15622d8', adapterVersion: 'spine-isnet-anime-rgba-1',
    role: 'background-removal', supportedDevices: ['cpu', 'cuda'], output: 'straight-alpha-rgba8',
    importAssets: [{ id: 'isnet-anime-onnx', fileName: 'isnet-anime.onnx', sha256: 'sha256-f15622d853e8260172812b657053460e20806f04b9e05147d49af7bed31a6e99' }],
    defaultParameters: { device: 'auto' }, rerunBoundary: { device: 'network' },
  },
  {
    id: 'u2netp', displayName: '轻量主体分割', modelName: 'U²-Netp',
    modelVersion: 'rembg-v0.0.0/309c8469', adapterVersion: 'spine-u2netp-matting-1',
    role: 'background-removal', supportedDevices: ['cpu', 'cuda'], output: 'straight-alpha-rgba8',
    importAssets: [{ id: 'u2netp-onnx', fileName: 'u2netp.onnx', sha256: 'sha256-309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8' }],
    defaultParameters: { device: 'auto', alphaMatting: false, foregroundThreshold: 240, backgroundThreshold: 10, trimapErodeRadius: 10 },
    rerunBoundary: { device: 'network', alphaMatting: 'matting', foregroundThreshold: 'matting', backgroundThreshold: 'matting', trimapErodeRadius: 'matting' },
  },
  {
    id: 'isnet-general',
    displayName: '通用图像分割',
    modelName: 'ISNet General quant8',
    modelVersion: 'isnet-general-quant8.onnx/d1ca3535',
    adapterVersion: 'spine-isnet-general-rgba-1',
    role: 'background-removal',
    supportedDevices: ['cpu', 'cuda'],
    output: 'straight-alpha-rgba8',
    importAssets: [{ id: 'isnet-general-onnx', fileName: 'isnet-general-quant8.onnx', sha256: 'sha256-d1ca3535c21b53d08fa3b640e5949389f82e764f6376a0502d44982c35cae482' }],
    defaultParameters: { device: 'auto' },
    rerunBoundary: { device: 'network' },
  },
  {
    id: 'frameronin-u2net',
    displayName: '通用主体分割',
    modelName: 'U²-Net',
    modelVersion: 'u2net.onnx/rembg-compatible',
    adapterVersion: 'spine-u2net-matting-1',
    role: 'background-removal',
    supportedDevices: ['cpu', 'cuda'],
    output: 'straight-alpha-rgba8',
    importAssets: [{ id: 'u2net-onnx', fileName: 'u2net.onnx', sha256: 'sha256-8d10d2f3bb75ae3b6d527c77944fc5e7dcd94b29809d47a739a7a728a912b491' }],
    defaultParameters: { device: 'auto', alphaMatting: true, foregroundThreshold: 240, backgroundThreshold: 10, trimapErodeRadius: 10 },
    rerunBoundary: { device: 'network', alphaMatting: 'matting', foregroundThreshold: 'matting', backgroundThreshold: 'matting', trimapErodeRadius: 'matting' },
  },
  {
    id: 'svl-birefnet-hr',
    displayName: '高分辨率抠图',
    modelName: 'BiRefNet HR-matting',
    modelVersion: '5d6b6f8adcb5b417c871b1d84ceaae9871355b7f',
    adapterVersion: 'spine-birefnet-linear-rgb-2',
    role: 'background-removal',
    supportedDevices: ['cpu', 'cuda'],
    output: 'straight-alpha-rgba8',
    importAssets: [
      { id: 'birefnet-config', fileName: 'BiRefNet_config.py', sha256: 'sha256-e7b8c2a74f6cea6a59553d517f71d47f2c1d90e670a13416af17c25fe2f3dc52' },
      { id: 'birefnet-model-code', fileName: 'birefnet.py', sha256: 'sha256-2a45b4e0ece72d7c4212bca1a988e7d7e52bfe9f98ec59c58b8809c8a8b7a831' },
      { id: 'birefnet-transformers-config', fileName: 'config.json', sha256: 'sha256-d0b779ee9a76bf079673c5852c346f439591f016ca0d778a87bbd1dcbe24398a' },
      { id: 'birefnet-weights', fileName: 'model.safetensors', sha256: 'sha256-a5a4de698739ea5e0e8bbab28e1b293dde95092b87a442d566cbc585c53cef55' },
    ],
    defaultParameters: { device: 'auto', inferenceSize: 'auto', backgroundRgb: [255, 255, 255], shrinkRadius: 0 },
    rerunBoundary: { device: 'network', inferenceSize: 'network', backgroundRgb: 'rgba-reconstruction', shrinkRadius: 'rgba-reconstruction' },
  },
  {
    id: 'svl-corridor-key',
    displayName: '绿蓝幕精细抠图',
    modelName: 'EZ-CorridorKey',
    modelVersion: '35b6b75041dbe30c1bbdf8f9af2d91070a782774',
    adapterVersion: 'spine-corridor-key-rgba-2',
    role: 'green-blue-refinement',
    supportedDevices: ['cuda'],
    output: 'straight-alpha-rgba8',
    importAssets: [
      { id: 'corridor-source', fileName: 'source.zip', sha256: 'sha256-fec11347cef3f527e7da0466d61ded11a3f2fdbfc62e3adc4f932cdda1d4e480' },
      { id: 'corridor-green', fileName: 'CorridorKey_v1.0.pth', sha256: 'sha256-a03827f58e8c79b2ca26031bf67c77db5390dc1718c1ffc5b7aed8b57315788f' },
      { id: 'corridor-blue', fileName: 'CorridorKeyBlue_1.0.pth', sha256: 'sha256-75c78e75ce9fec70b2a0b815111f10471021f6d4892222bf286b4d6b7a4d0da2' },
      { id: 'birefnet-config', fileName: 'BiRefNet_config.py', sha256: 'sha256-e7b8c2a74f6cea6a59553d517f71d47f2c1d90e670a13416af17c25fe2f3dc52' },
      { id: 'birefnet-model-code', fileName: 'birefnet.py', sha256: 'sha256-2a45b4e0ece72d7c4212bca1a988e7d7e52bfe9f98ec59c58b8809c8a8b7a831' },
      { id: 'birefnet-transformers-config', fileName: 'config.json', sha256: 'sha256-d0b779ee9a76bf079673c5852c346f439591f016ca0d778a87bbd1dcbe24398a' },
      { id: 'birefnet-weights', fileName: 'model.safetensors', sha256: 'sha256-a5a4de698739ea5e0e8bbab28e1b293dde95092b87a442d566cbc585c53cef55' },
    ],
    defaultParameters: { device: 'auto', screen: 'green', coarseMask: 'chroma', backgroundRgb: [0, 255, 0], coarseThreshold: 42, coarseSoftness: 8, inferenceSize: 'auto', colorSpace: 'srgb', despillStrength: 0.5, refinerScale: 1, despeckleEnabled: true, despeckleSize: 400, garbageMatteEnabled: false, garbageMattePixels: 20 },
    rerunBoundary: { device: 'refinement', screen: 'refinement', coarseMask: 'network', backgroundRgb: 'network', coarseThreshold: 'network', coarseSoftness: 'network', inferenceSize: 'network', colorSpace: 'refinement', despillStrength: 'refinement', refinerScale: 'refinement', despeckleEnabled: 'refinement', despeckleSize: 'refinement', garbageMatteEnabled: 'refinement', garbageMattePixels: 'refinement' },
  },
  {
    id: 'svl-esr-smoothing',
    displayName: '模型辅助平滑',
    modelName: 'Real-ESRGAN x4plus anime',
    modelVersion: 'realesrgan-ncnn-vulkan-20220424',
    adapterVersion: 'spine-esr-original-size-1',
    role: 'pre-smoothing',
    supportedDevices: ['vulkan'],
    output: 'straight-alpha-rgba8',
    importAssets: [{ id: 'realesrgan-runtime', fileName: 'runtime.zip', sha256: 'sha256-abc02804e17982a3be33675e4d471e91ea374e65b70167abc09e31acb412802d' }],
    defaultParameters: { device: 'auto' },
    rerunBoundary: { device: 'preprocess' },
  },
] as const;

export function getCutoutModelRegistration(modelId: string): CutoutModelRegistration | undefined {
  return CUTOUT_MODEL_REGISTRY.find((entry) => entry.id === modelId);
}
