import type { ModelCapability, ModelCategory, ModelFunctionTag } from './types';
import { DMX_IMAGE_BINDINGS, DMX_IMAGE_EXACT_MODELS } from './dmxImageBindingManifest';

export interface ModelCapabilityProfile {
  category: ModelCategory;
  functionTags: ModelFunctionTag[];
  capabilities: ModelCapability[];
  displayName?: string;
  imageParameters?: Partial<Record<ImageParameterOperation, ModelImageParameterProfile>>;
}

export type ImageParameterOperation = Extract<
  ModelFunctionTag,
  'text_to_image' | 'image_edit' | 'image_fusion' | 'image_variation'
>;

export type ModelImageParameterKey = 'quality' | 'aspectRatio' | 'dimensions';

export interface ModelImageParameterCapability {
  state: 'supported' | 'unsupported';
  values: string[];
  defaultValue: 'model_default';
  defaultSource: 'model' | 'provider-contract';
  source: 'formal-registry' | 'provider-doc';
  evidenceStatus: 'declared' | 'provider-verified';
  reference: string;
}

export type ModelImageParameterProfile = Record<
  ModelImageParameterKey,
  ModelImageParameterCapability
>;

const GPT_IMAGE_PARAMETER_PROFILE: ModelImageParameterProfile = {
  quality: {
    state: 'supported',
    values: ['low', 'medium', 'high'],
    defaultValue: 'model_default',
    defaultSource: 'model',
    source: 'provider-doc',
    evidenceStatus: 'declared',
    reference: 'docs/绘图模型调用/02-OpenAI-GPT-Image.md',
  },
  aspectRatio: {
    state: 'supported',
    values: ['1:1', '3:2', '2:3'],
    defaultValue: 'model_default',
    defaultSource: 'model',
    source: 'provider-doc',
    evidenceStatus: 'declared',
    reference: 'docs/绘图模型调用/02-OpenAI-GPT-Image.md',
  },
  dimensions: {
    state: 'supported',
    values: ['1024x1024', '1536x1024', '1024x1536'],
    defaultValue: 'model_default',
    defaultSource: 'model',
    source: 'provider-doc',
    evidenceStatus: 'declared',
    reference: 'docs/绘图模型调用/02-OpenAI-GPT-Image.md',
  },
};

const GEMINI_FLASH_IMAGE_PARAMETER_PROFILE = createImageParameterProfile({
  aspectRatioValues: ['1:1', '1:4', '1:8', '2:3', '3:2', '3:4', '4:1', '4:3', '4:5', '5:4', '8:1', '9:16', '16:9', '21:9'],
  dimensionValues: ['1K', '2K', '4K'],
  reference: 'docs/绘图模型调用/04-Gemini绘图.md',
});

const GEMINI_FLASH_LITE_IMAGE_PARAMETER_PROFILE = createImageParameterProfile({
  aspectRatioValues: ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'],
  dimensionValues: ['1K'],
  reference: 'docs/绘图模型调用/04-Gemini绘图.md',
});

const GEMINI_PRO_IMAGE_PARAMETER_PROFILE = createImageParameterProfile({
  aspectRatioValues: ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'],
  dimensionValues: ['1K', '2K', '4K'],
  reference: 'docs/绘图模型调用/04-Gemini绘图.md',
});

const GEMINI_25_IMAGE_PARAMETER_PROFILE = createImageParameterProfile({
  aspectRatioValues: ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'],
  reference: 'docs/绘图模型调用/04-Gemini绘图.md',
});

const SEEDREAM_5_PRO_PARAMETER_PROFILE = createImageParameterProfile({
  dimensionValues: ['1K', '2K'],
  reference: 'docs/绘图模型调用/03-豆包即梦-Seedream.md',
});

const SEEDREAM_5_LITE_PARAMETER_PROFILE = createImageParameterProfile({
  dimensionValues: ['2K', '3K', '4K'],
  reference: 'docs/绘图模型调用/03-豆包即梦-Seedream.md',
});

const SEEDREAM_4_PARAMETER_PROFILE = createImageParameterProfile({
  dimensionValues: ['2K', '4K'],
  reference: 'docs/绘图模型调用/03-豆包即梦-Seedream.md',
});

const WAN_26_T2I_PARAMETER_PROFILE = createImageParameterProfile({
  dimensionValues: ['1280x1280'],
  reference: 'docs/绘图模型调用/05-阿里万相-Wan.md',
});

const WAN_26_IMAGE_PARAMETER_PROFILE = createImageParameterProfile({
  dimensionValues: ['1024x1024', '1280x1280'],
  reference: 'docs/绘图模型调用/05-阿里万相-Wan.md',
});

const WAN_27_PARAMETER_PROFILE = createImageParameterProfile({
  dimensionValues: ['2K'],
  reference: 'docs/绘图模型调用/05-阿里万相-Wan.md',
});

const WAN_27_PRO_PARAMETER_PROFILE = createImageParameterProfile({
  dimensionValues: ['2K', '4K'],
  reference: 'docs/绘图模型调用/05-阿里万相-Wan.md',
});

const QWEN_LEGACY_GENERATE_PARAMETER_PROFILE = createImageParameterProfile({
  dimensionValues: ['1328x1328', '1664x928'],
  reference: 'docs/绘图模型调用/06-千问-Qwen.md',
});

const QWEN_LEGACY_EDIT_PARAMETER_PROFILE = createImageParameterProfile({
  dimensionValues: ['1024x1024', '1536x1024'],
  reference: 'docs/绘图模型调用/06-千问-Qwen.md',
});

const QWEN_2_PARAMETER_PROFILE = createImageParameterProfile({
  dimensionValues: ['1024x1024', '2048x2048'],
  reference: 'docs/绘图模型调用/06-千问-Qwen.md',
});

const Z_IMAGE_PARAMETER_PROFILE = createImageParameterProfile({
  dimensionValues: ['1024x1536', '1120x1440'],
  reference: 'docs/绘图模型调用/07-Z-Image.md',
});

const MODEL_CAPABILITY_REGISTRY: Record<string, ModelCapabilityProfile> = {
  'gpt-image-2': {
      category: 'image',
      functionTags: ['text_to_image', 'image_edit'],
      capabilities: ['text_to_image', 'transparent', 'image_edit'],
      displayName: 'GPT Image 2',
      imageParameters: {
        text_to_image: GPT_IMAGE_PARAMETER_PROFILE,
        image_edit: GPT_IMAGE_PARAMETER_PROFILE,
      },
  },
  'gpt-image-2-ssvip': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2 SSVIP',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2-03': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2 03',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2.5-sunburst': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2.5 Sunburst',
    // Expose the existing workbench parameter subset shared with GPT Image 2.
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2.5-sunburst-cdx': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2.5 Sunburst CDX',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2.5-sunburst-ssvip': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2.5 Sunburst SSVIP',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2.5-flare': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2.5 Flare',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2.5-flare-cdx': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2.5 Flare CDX',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2.5-flare-ssvip': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2.5 Flare SSVIP',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2.6-sunburst': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2.6 Sunburst',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2.6-sunburst-ssvip': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2.6 Sunburst SSVIP',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2.6-sunburst-cdx': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2.6 Sunburst CDX',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2.6-flare': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2.6 Flare',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2.6-flare-ssvip': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2.6 Flare SSVIP',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-2.6-flare-cdx': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit'],
    displayName: 'GPT Image 2.6 Flare CDX',
    imageParameters: { text_to_image: GPT_IMAGE_PARAMETER_PROFILE, image_edit: GPT_IMAGE_PARAMETER_PROFILE },
  },
  'gpt-image-1.5': {
      category: 'image',
      functionTags: ['text_to_image', 'image_edit'],
      capabilities: ['text_to_image', 'transparent', 'image_edit'],
      imageParameters: {
        text_to_image: GPT_IMAGE_PARAMETER_PROFILE,
        image_edit: GPT_IMAGE_PARAMETER_PROFILE,
      },
  },
  'gemini-nano-banana-3': {
      category: 'image',
      functionTags: ['text_to_image', 'image_edit', 'image_fusion'],
      capabilities: ['text_to_image', 'image_edit', 'multi_image', 'image_to_image', 'transparent'],
      displayName: 'Nano Banana 3',
      imageParameters: parameterProfiles(
        GEMINI_FLASH_IMAGE_PARAMETER_PROFILE,
        ['text_to_image', 'image_edit', 'image_fusion'],
      ),
  },
  'gemini-nano-banana-2.1': {
      category: 'image',
      functionTags: ['text_to_image', 'image_edit', 'image_fusion'],
      capabilities: ['text_to_image', 'image_edit', 'multi_image', 'image_to_image'],
      displayName: 'Nano Banana 2.1',
      imageParameters: parameterProfiles(
        GEMINI_FLASH_IMAGE_PARAMETER_PROFILE,
        ['text_to_image', 'image_edit', 'image_fusion'],
      ),
  },
  'gemini-3.1-flash-image': {
      category: 'image',
      functionTags: ['text_to_image', 'image_edit', 'image_fusion'],
      capabilities: ['text_to_image', 'image_edit', 'multi_image', 'image_to_image'],
      imageParameters: parameterProfiles(
        GEMINI_FLASH_IMAGE_PARAMETER_PROFILE,
        ['text_to_image', 'image_edit', 'image_fusion'],
      ),
  },
  'gemini-3.1-flash-lite-image': {
      category: 'image',
      functionTags: ['text_to_image', 'image_edit', 'image_fusion'],
      capabilities: ['text_to_image', 'image_edit', 'multi_image', 'image_to_image'],
      imageParameters: parameterProfiles(
        GEMINI_FLASH_LITE_IMAGE_PARAMETER_PROFILE,
        ['text_to_image', 'image_edit', 'image_fusion'],
      ),
  },
  'gemini-3-pro-image': {
      category: 'image',
      functionTags: ['text_to_image', 'image_edit', 'image_fusion'],
      capabilities: ['text_to_image', 'image_edit', 'multi_image', 'image_to_image'],
      imageParameters: parameterProfiles(
        GEMINI_PRO_IMAGE_PARAMETER_PROFILE,
        ['text_to_image', 'image_edit', 'image_fusion'],
      ),
  },
  'gemini-2.5-flash-image': {
      category: 'image',
      functionTags: ['text_to_image', 'image_edit', 'image_fusion'],
      capabilities: ['text_to_image', 'image_edit', 'multi_image', 'image_to_image'],
      imageParameters: parameterProfiles(
        GEMINI_25_IMAGE_PARAMETER_PROFILE,
        ['text_to_image', 'image_edit', 'image_fusion'],
      ),
  },
  'doubao-seedream-5-0-pro-260628': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit', 'image_fusion'],
    capabilities: ['text_to_image', 'image_edit', 'multi_image', 'image_to_image'],
    imageParameters: parameterProfiles(
      SEEDREAM_5_PRO_PARAMETER_PROFILE,
      ['text_to_image', 'image_edit', 'image_fusion'],
    ),
  },
  'doubao-seedream-5.0-lite': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit', 'image_fusion'],
    capabilities: ['text_to_image', 'image_edit', 'multi_image', 'image_to_image'],
    imageParameters: parameterProfiles(
      SEEDREAM_5_LITE_PARAMETER_PROFILE,
      ['text_to_image', 'image_edit', 'image_fusion'],
    ),
  },
  'doubao-seedream-4-5-251128': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit', 'image_fusion'],
    capabilities: ['text_to_image', 'image_edit', 'multi_image', 'image_to_image'],
    imageParameters: parameterProfiles(
      SEEDREAM_4_PARAMETER_PROFILE,
      ['text_to_image', 'image_edit', 'image_fusion'],
    ),
  },
  'doubao-seedream-4-0-250828': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit', 'image_fusion'],
    capabilities: ['text_to_image', 'image_edit', 'multi_image', 'image_to_image'],
    imageParameters: parameterProfiles(
      SEEDREAM_4_PARAMETER_PROFILE,
      ['text_to_image', 'image_edit', 'image_fusion'],
    ),
  },
  'wan2.6-t2i': {
    category: 'image',
    functionTags: ['text_to_image'],
    capabilities: ['text_to_image'],
    imageParameters: parameterProfiles(WAN_26_T2I_PARAMETER_PROFILE, ['text_to_image']),
  },
  'wan2.6-image': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit', 'image_to_image'],
    imageParameters: parameterProfiles(WAN_26_IMAGE_PARAMETER_PROFILE, ['text_to_image', 'image_edit']),
  },
  'wan2.7-image': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit', 'image_to_image'],
    imageParameters: parameterProfiles(WAN_27_PARAMETER_PROFILE, ['text_to_image', 'image_edit']),
  },
  'wan2.7-image-pro': {
    category: 'image',
    functionTags: ['text_to_image', 'image_edit'],
    capabilities: ['text_to_image', 'image_edit', 'image_to_image'],
    imageParameters: parameterProfiles(WAN_27_PRO_PARAMETER_PROFILE, ['text_to_image', 'image_edit']),
  },
  'qwen-image': {
    category: 'image',
    functionTags: ['text_to_image'],
    capabilities: ['text_to_image'],
    imageParameters: parameterProfiles(QWEN_LEGACY_GENERATE_PARAMETER_PROFILE, ['text_to_image']),
  },
  'qwen-image-edit': {
    category: 'image',
    functionTags: ['image_edit'],
    capabilities: ['image_edit'],
    imageParameters: parameterProfiles(QWEN_LEGACY_EDIT_PARAMETER_PROFILE, ['image_edit']),
  },
  'qwen-image-max': {
    category: 'image',
    functionTags: ['text_to_image'],
    capabilities: ['text_to_image'],
    imageParameters: parameterProfiles(QWEN_LEGACY_GENERATE_PARAMETER_PROFILE, ['text_to_image']),
  },
  'qwen-image-plus-2026-01-09': {
    category: 'image',
    functionTags: ['text_to_image'],
    capabilities: ['text_to_image'],
    imageParameters: parameterProfiles(QWEN_LEGACY_GENERATE_PARAMETER_PROFILE, ['text_to_image']),
  },
  'qwen-image-2.0': {
      category: 'image',
      functionTags: ['text_to_image', 'image_edit', 'image_fusion'],
      capabilities: ['text_to_image', 'image_edit', 'multi_image', 'image_to_image'],
      imageParameters: parameterProfiles(
        QWEN_2_PARAMETER_PROFILE,
        ['text_to_image', 'image_edit', 'image_fusion'],
      ),
  },
  'qwen-image-2.0-pro': {
      category: 'image',
      functionTags: ['text_to_image', 'image_edit', 'image_fusion'],
      capabilities: ['text_to_image', 'image_edit', 'multi_image', 'image_to_image'],
      imageParameters: parameterProfiles(
        QWEN_2_PARAMETER_PROFILE,
        ['text_to_image', 'image_edit', 'image_fusion'],
      ),
  },
  'qwen-image-edit-max-2026-01-16': {
      category: 'image',
      functionTags: ['image_edit', 'image_fusion'],
      capabilities: ['image_edit', 'multi_image', 'image_to_image'],
      imageParameters: parameterProfiles(
        QWEN_LEGACY_EDIT_PARAMETER_PROFILE,
        ['image_edit', 'image_fusion'],
      ),
  },
  'qwen-image-edit-plus-20260226': {
      category: 'image',
      functionTags: ['image_edit', 'image_fusion'],
      capabilities: ['image_edit', 'multi_image', 'image_to_image'],
      imageParameters: parameterProfiles(
        QWEN_LEGACY_EDIT_PARAMETER_PROFILE,
        ['image_edit', 'image_fusion'],
      ),
  },
  'z-image-turbo': {
    category: 'image',
    functionTags: ['text_to_image'],
    capabilities: ['text_to_image'],
    imageParameters: parameterProfiles(Z_IMAGE_PARAMETER_PROFILE, ['text_to_image']),
  },
  'recraft-v4.1-pro-vector': {
    category: 'image',
    functionTags: [],
    capabilities: [],
  },
  'viduq3-pro': {
    category: 'video',
    functionTags: ['text_to_video', 'image_to_video', 'first_last_frame_video'],
    capabilities: [
      'text_to_video',
      'image_to_video',
      'first_frame_video',
      'first_last_frame_video',
    ],
    displayName: 'Vidu Q3 Pro',
  },
  'wan2.6-t2v': {
    category: 'video',
    functionTags: ['text_to_video'],
    capabilities: ['text_to_video'],
    displayName: 'Wan 2.6 文生视频',
  },
  'wan2.6-i2v': {
    category: 'video',
    functionTags: ['image_to_video'],
    capabilities: ['image_to_video', 'first_frame_video'],
    displayName: 'Wan 2.6 首帧生视频',
  },
  'wan2.7-t2v-2026-06-12': {
    category: 'video',
    functionTags: ['text_to_video'],
    capabilities: ['text_to_video'],
    displayName: 'Wan 2.7 文生视频',
  },
  'wan2.7-i2v-2026-04-25': {
    category: 'video',
    functionTags: ['image_to_video', 'first_last_frame_video', 'video_extend'],
    capabilities: ['image_to_video', 'first_frame_video', 'first_last_frame_video', 'video_extend'],
    displayName: 'Wan 2.7 首帧生视频',
  },
  'wan2.7-r2v-2026-06-12': {
    category: 'video',
    functionTags: ['storyboard_grid_video', 'multi_subject_reference_video'],
    capabilities: ['storyboard_grid_video', 'multi_subject_reference_video'],
    displayName: 'Wan 2.7 宫格故事板',
  },
  'kling-v2-6-text2video': {
    category: 'video',
    functionTags: ['text_to_video'],
    capabilities: ['text_to_video'],
    displayName: 'Kling v2.6 文生视频',
  },
  'kling-v2-6-image2video': {
    category: 'video',
    functionTags: ['image_to_video', 'first_last_frame_video'],
    capabilities: ['image_to_video', 'first_frame_video', 'first_last_frame_video'],
    displayName: 'Kling v2.6 图生视频',
  },
  'kling-v3': {
    category: 'video',
    functionTags: [
      'text_to_video',
      'image_to_video',
      'first_last_frame_video',
      'subject_control_video',
      'multi_shot_image_video',
    ],
    capabilities: [
      'text_to_video',
      'image_to_video',
      'first_frame_video',
      'first_last_frame_video',
      'subject_control_video',
      'multi_shot_image_video',
    ],
    displayName: 'Kling v3',
  },
  'viduq2-pro': {
    category: 'video',
    functionTags: ['first_last_frame_video'],
    capabilities: ['image_to_video', 'first_frame_video', 'first_last_frame_video'],
    displayName: 'Vidu Q2 Pro',
  },
  'viduq2-ctv': {
    category: 'video',
    functionTags: ['reference_to_video'],
    capabilities: ['reference_to_video'],
    displayName: 'Vidu Q2 CTV',
  },
  'minimax-hailuo-02': {
    category: 'video',
    functionTags: ['text_to_video', 'image_to_video', 'first_last_frame_video'],
    capabilities: [
      'text_to_video',
      'image_to_video',
      'first_frame_video',
      'first_last_frame_video',
    ],
    displayName: 'MiniMax Hailuo 02',
  },
  'minimax-hailuo-2.3': {
    category: 'video',
    functionTags: ['text_to_video', 'image_to_video'],
    capabilities: ['text_to_video', 'image_to_video', 'first_frame_video'],
    displayName: 'MiniMax Hailuo 2.3',
  },
  'minimax-hailuo-2.3-fast': {
    category: 'video',
    functionTags: ['image_to_video'],
    capabilities: ['image_to_video', 'first_frame_video'],
    displayName: 'MiniMax Hailuo 2.3 Fast',
  },
  'doubao-seedance-1-5-pro-responses': {
    category: 'video',
    functionTags: ['text_to_video', 'image_to_video', 'first_last_frame_video'],
    capabilities: [
      'text_to_video',
      'image_to_video',
      'first_frame_video',
      'first_last_frame_video',
    ],
    displayName: 'Seedance 1.5 Pro',
  },
  'doubao-seedance-2-0-260128': {
    category: 'video',
    functionTags: [
      'text_to_video',
      'image_to_video',
      'first_last_frame_video',
      'reference_to_video',
      'video_edit',
      'video_extend',
    ],
    capabilities: [
      'text_to_video',
      'image_to_video',
      'first_frame_video',
      'first_last_frame_video',
      'reference_to_video',
      'video_edit',
      'video_extend',
    ],
    displayName: 'Seedance 2.0',
  },
  'doubao-seedance-2-0-fast-260128': {
    category: 'video',
    functionTags: [
      'text_to_video',
      'image_to_video',
      'first_last_frame_video',
      'reference_to_video',
      'video_edit',
      'video_extend',
    ],
    capabilities: [
      'text_to_video',
      'image_to_video',
      'first_frame_video',
      'first_last_frame_video',
      'reference_to_video',
      'video_edit',
      'video_extend',
    ],
    displayName: 'Seedance 2.0 Fast',
  },
  'music-2.0': {
    category: 'audio',
    functionTags: ['music_generation'],
    capabilities: ['music_generation', 'instrumental_music'],
  },
  'music-2.5': {
    category: 'audio',
    functionTags: ['music_generation'],
    capabilities: ['music_generation', 'instrumental_music'],
  },
  'music-2.6': {
    category: 'audio',
    functionTags: ['music_generation'],
    capabilities: ['music_generation', 'instrumental_music'],
  },
  lyric_generation: {
      category: 'audio',
      functionTags: ['lyric_generation'],
      capabilities: ['lyric_generation'],
      displayName: '歌词生成',
  },
};

export function findModelCapabilityProfile(remoteModelId: string): ModelCapabilityProfile | null {
  const exactName = remoteModelId.trim();
  const dmxModel = DMX_IMAGE_EXACT_MODELS.find((model) => model.exactRemoteModelId === exactName);
  if (dmxModel) {
    const operations = new Set(
      DMX_IMAGE_BINDINGS
        .filter((binding) => binding.exactRemoteModelId === exactName)
        .map((binding) => binding.operation),
    );
    const functionTags: ModelFunctionTag[] = [];
    const capabilities: ModelCapability[] = [];
    if (operations.has('text_to_image')) {
      functionTags.push('text_to_image');
      capabilities.push('text_to_image');
    }
    if (operations.has('image_edit') || operations.has('image_to_image') || operations.has('multi_turn_edit') || operations.has('interactive_edit')) {
      functionTags.push('image_edit');
      capabilities.push('image_edit', 'image_to_image');
    }
    if (operations.has('image_fusion') || operations.has('group_generation') || operations.has('interleave')) {
      functionTags.push('image_fusion');
      capabilities.push('multi_image', 'image_to_image');
    }
    const parameterSource = MODEL_CAPABILITY_REGISTRY[normalizeBaseModelName(exactName.toLowerCase())];
    return cloneProfile({
      category: 'image',
      functionTags: [...new Set(functionTags)],
      capabilities: [...new Set(capabilities)],
      displayName: parameterSource?.displayName ?? exactName,
      ...(parameterSource?.imageParameters ? { imageParameters: parameterSource.imageParameters } : {}),
    });
  }
  if (DMX_IMAGE_EXACT_MODELS.some((model) => model.exactRemoteModelId.toLowerCase() === exactName.toLowerCase())) return null;
  const exactHailuoNames: Readonly<Record<string, string>> = {
    'minimax-hailuo-02': 'MiniMax-Hailuo-02',
    'minimax-hailuo-2.3': 'MiniMax-Hailuo-2.3',
    'minimax-hailuo-2.3-fast': 'MiniMax-Hailuo-2.3-Fast',
    'kling-v2-6-text2video': 'kling-v2-6-text2video',
    'kling-v2-6-image2video': 'kling-v2-6-image2video',
    'kling-v3': 'kling-v3',
    'wan2.6-t2v': 'wan2.6-t2v',
    'wan2.6-i2v': 'wan2.6-i2v',
    'wan2.7-t2v-2026-06-12': 'wan2.7-t2v-2026-06-12',
    'wan2.7-i2v-2026-04-25': 'wan2.7-i2v-2026-04-25',
  };
  const requiredExactName = exactHailuoNames[exactName.toLowerCase()];
  if (requiredExactName && exactName !== requiredExactName) {
    return null;
  }
  const baseName = normalizeBaseModelName(exactName.toLowerCase());
  const profile = MODEL_CAPABILITY_REGISTRY[baseName];
  return profile ? cloneProfile(profile) : null;
}

export function findModelImageParameterProfile(
  remoteModelId: string,
  operation: ImageParameterOperation,
): ModelImageParameterProfile | null {
  const parameters = findModelCapabilityProfile(remoteModelId)?.imageParameters?.[operation];
  return parameters ? cloneImageParameterProfile(parameters) : null;
}

export function normalizeBaseModelName(name: string) {
  return name
    .replace(/\.text-to-image$/, '')
    .replace(/\.image-edit$/, '')
    .replace(/\.multi-image-fusion$/, '')
    .replace(/\.music-generation$/, '')
    .replace(/\.text-to-music$/, '')
    .replace(/\.lyrics-generation$/, '');
}

function cloneProfile(profile: ModelCapabilityProfile): ModelCapabilityProfile {
  return {
    ...profile,
    functionTags: [...profile.functionTags],
    capabilities: [...profile.capabilities],
    ...(profile.imageParameters
      ? {
          imageParameters: Object.fromEntries(
            Object.entries(profile.imageParameters).map(([operation, parameters]) => [
              operation,
              parameters
                ? Object.fromEntries(
                    Object.entries(parameters).map(([key, capability]) => [
                      key,
                      { ...capability, values: [...capability.values] },
                    ]),
                  )
                : parameters,
            ]),
          ) as ModelCapabilityProfile['imageParameters'],
        }
      : {}),
  };
}

function createImageParameterProfile({
  qualityValues = [],
  aspectRatioValues = [],
  dimensionValues = [],
  reference,
}: {
  qualityValues?: string[];
  aspectRatioValues?: string[];
  dimensionValues?: string[];
  reference: string;
}): ModelImageParameterProfile {
  const capability = (values: string[]): ModelImageParameterCapability => ({
    state: values.length ? 'supported' : 'unsupported',
    values: [...values],
    defaultValue: 'model_default',
    defaultSource: 'model',
    source: 'provider-doc',
    evidenceStatus: 'declared',
    reference,
  });
  return {
    quality: capability(qualityValues),
    aspectRatio: capability(aspectRatioValues),
    dimensions: capability(dimensionValues),
  };
}

function parameterProfiles(
  profile: ModelImageParameterProfile,
  operations: readonly ImageParameterOperation[],
) {
  return Object.fromEntries(
    operations.map((operation) => [operation, profile]),
  ) as Partial<Record<ImageParameterOperation, ModelImageParameterProfile>>;
}

function cloneImageParameterProfile(
  profile: ModelImageParameterProfile,
): ModelImageParameterProfile {
  return Object.fromEntries(
    Object.entries(profile).map(([key, capability]) => [
      key,
      { ...capability, values: [...capability.values] },
    ]),
  ) as ModelImageParameterProfile;
}
