import type {
  ApiSettingsState,
  ModelListContract,
  ModelCapability,
  ModelCategory,
  ModelFunctionTag,
  ModelOperationEndpoint,
  ModelTaskOperationEndpoint,
  ModelTaskOperationSet,
  ModelInvocationAuthStrategy,
  ProviderProfileId,
  ReasoningOperationProfileId,
  VideoOperationProfileId,
  ImageOperationProfileId,
  AudioOperationProfileId,
  ModelListContractId,
  ProviderTransportPolicy,
} from './types';
import dmxGptImageTextToImageOperation from './dmxGptImageTextToImageOperation.json';
import {
  DMX_IMAGE_EXACT_MODELS,
  isCustomReskinImageProfileId,
  resolveDmxImageBinding,
} from './dmxImageBindingManifest';

export const API_SETTINGS_STORAGE_KEY = 'gct.apiSettings.v2';
export const LEGACY_API_SETTINGS_STORAGE_KEY = 'gct.apiSettings.v1';
/** Legacy key retained only for one-way Vault migration and existing callers. */
export const API_SECRET_STORAGE_KEY = 'gct.apiSecrets.v1';
export const API_SECRET_INSTALL_STORAGE_KEY = 'gct.apiSecrets.install.v1';
export const API_SECRET_V3_STORAGE_KEY = 'gct.apiSecrets.v3';
export const API_SETTINGS_SCHEMA_VERSION = 2 as const;
export const API_SETTINGS_MAX_KEY_LENGTH = 4096;
export const API_SETTINGS_MAX_REQUEST_BYTES = 64 * 1024;
export const API_SETTINGS_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const API_SETTINGS_REQUEST_TIMEOUT_MS = 15_000;
export const API_SETTINGS_SUPPORTED_ORIGIN = 'http://127.0.0.1:5173';

export const MODEL_LIST_CONTRACT_IDS: readonly ModelListContractId[] = [
  'dmx-model-list-v1',
  'openai-model-list-v1',
  'gemini-model-list-v1',
  'custom-model-list-v1',
];

export const DEFAULT_PROVIDER_TRANSPORT_POLICY: ProviderTransportPolicy = 'https-only';

export const DMX_MODEL_LIST_CONTRACT: ModelListContract = {
  contractId: 'dmx-model-list-v1',
  method: 'GET',
  path: '/v1/models',
  authStrategy: 'custom-headers',
  headers: [
    {
      name: 'Authorization',
      valueSource: 'api-key',
    },
    {
      name: 'Accept',
      valueSource: 'static',
      value: 'application/json',
    },
    {
      name: 'Dmx-Api-User',
      valueSource: 'user-input',
      value: '',
    },
  ],
  responseShape: 'openai-model-list',
  transportPolicy: DEFAULT_PROVIDER_TRANSPORT_POLICY,
};

export const OPENAI_COMPAT_MODEL_LIST_CONTRACT: ModelListContract = {
  contractId: 'openai-model-list-v1',
  method: 'GET',
  path: '/models',
  authStrategy: 'bearer',
  headers: [
    {
      name: 'Authorization',
      valueSource: 'bearer-api-key',
    },
  ],
  responseShape: 'openai-model-list',
  transportPolicy: DEFAULT_PROVIDER_TRANSPORT_POLICY,
};

export const GEMINI_MODEL_LIST_CONTRACT: ModelListContract = {
  contractId: 'gemini-model-list-v1',
  method: 'GET',
  path: '/v1beta/models',
  authStrategy: 'x-goog-api-key',
  headers: [
    {
      name: 'x-goog-api-key',
      valueSource: 'api-key',
    },
  ],
  responseShape: 'array',
  transportPolicy: DEFAULT_PROVIDER_TRANSPORT_POLICY,
};

export const CUSTOM_MODEL_LIST_CONTRACT: ModelListContract = {
  contractId: 'custom-model-list-v1',
  method: 'GET',
  path: '/models',
  authStrategy: 'custom-headers',
  headers: [
    {
      name: 'Authorization',
      valueSource: 'bearer-api-key',
    },
  ],
  responseShape: 'openai-model-list',
  transportPolicy: DEFAULT_PROVIDER_TRANSPORT_POLICY,
};

export const PROVIDER_PROFILE_LABELS: Record<ProviderProfileId, string> = {
  dmxapi: 'DMX API',
  'openai-compatible': 'OpenAI 兼容',
  gemini: 'Gemini 官方 API',
  custom: '自定义',
};

export function modelListContractForProviderProfile(
  profileId: ProviderProfileId,
): ModelListContract {
  const source =
    profileId === 'dmxapi'
      ? DMX_MODEL_LIST_CONTRACT
      : profileId === 'openai-compatible'
        ? OPENAI_COMPAT_MODEL_LIST_CONTRACT
        : profileId === 'gemini'
          ? GEMINI_MODEL_LIST_CONTRACT
          : CUSTOM_MODEL_LIST_CONTRACT;
  return cloneModelListContract(source);
}

export function modelListContractIdForProviderProfile(
  profileId: ProviderProfileId,
): ModelListContractId {
  if (profileId === 'dmxapi') return 'dmx-model-list-v1';
  if (profileId === 'openai-compatible') return 'openai-model-list-v1';
  if (profileId === 'gemini') return 'gemini-model-list-v1';
  return 'custom-model-list-v1';
}

export function modelListContractForId(contractId: ModelListContractId): ModelListContract {
  switch (contractId) {
    case 'dmx-model-list-v1':
      return cloneModelListContract(DMX_MODEL_LIST_CONTRACT);
    case 'openai-model-list-v1':
      return cloneModelListContract(OPENAI_COMPAT_MODEL_LIST_CONTRACT);
    case 'gemini-model-list-v1':
      return cloneModelListContract(GEMINI_MODEL_LIST_CONTRACT);
    case 'custom-model-list-v1':
      return cloneModelListContract(CUSTOM_MODEL_LIST_CONTRACT);
  }
}

export function cloneModelListContract(contract: ModelListContract): ModelListContract {
  return {
    ...contract,
    transportPolicy: contract.transportPolicy ?? DEFAULT_PROVIDER_TRANSPORT_POLICY,
    headers: contract.headers.map((header) => ({ ...header })),
  };
}

export const MODEL_CATEGORY_LABELS: Record<ModelCategory, string> = {
  reasoning_multimodal: '推理与视觉分析模型（VLM）',
  image: '生图模型',
  video: '视频模型',
  audio: '音乐模型',
};

export const MODEL_CATEGORY_DESCRIPTIONS: Record<ModelCategory, string> = {
  reasoning_multimodal: '用于模板视觉识件标定、跨结构姿势核验、提示词与结构化 JSON 分析。',
  image: '用于文生图、图生图、局部编辑、多图融合和透明背景素材。',
  video: '用于文生视频、图生视频、首尾帧、多关键帧和动作参考。',
  audio: '用于游戏 BGM、主题曲、结局曲和歌词草案的候选生成。',
};

export const CAPABILITY_LABELS: Record<ModelCapability, string> = {
  text_reasoning: '文本推理',
  vision_reasoning: '图片理解',
  structured_json: '结构化',
  prompt_optimize: '提示词',
  quality_check: '质检',
  text_to_image: '文生图',
  image_to_image: '图生图',
  image_edit: '图片编辑',
  multi_image: '多图参考',
  transparent: '透明背景',
  text_to_video: '文生视频',
  image_to_video: '图生视频',
  first_frame_video: '首帧',
  first_last_frame_video: '首尾帧',
  subject_control_video: '主体控制',
  multi_shot_image_video: '多镜头图生',
  reference_to_video: '多模态参考',
  video_edit: '视频编辑',
  video_extend: '视频延长',
  storyboard_grid_video: '宫格故事板',
  multi_subject_reference_video: '多主体参考',
  music_generation: '音乐生成',
  lyric_generation: '歌词生成',
  instrumental_music: '纯音乐',
};

export const FUNCTION_TAG_LABELS: Record<ModelFunctionTag, string> = {
  text_to_image: '生图',
  image_edit: '编辑',
  image_fusion: '融合',
  image_variation: '改图',
  text_to_video: '文生视频',
  image_to_video: '图生视频',
  first_last_frame_video: '首尾帧',
  subject_control_video: '主体控制',
  multi_shot_image_video: '多镜头图生',
  reference_to_video: '参考生视频',
  video_edit: '视频编辑',
  video_extend: '视频延长',
  storyboard_grid_video: '宫格故事板',
  multi_subject_reference_video: '多主体参考',
  music_generation: '音乐',
  lyric_generation: '歌词',
  reasoning: '推理',
};

export const REASONING_OPERATION_PROFILE_LABELS: Record<ReasoningOperationProfileId, string> = {
  'openai.chat-completions.v1': 'OpenAI Chat Completions',
  'openai.responses.v1': 'OpenAI Responses',
  'gemini.generate-content.v1beta': 'Gemini GenerateContent',
  'anthropic.messages.v1': 'Claude Messages',
};

export const VIDEO_OPERATION_PROFILE_LABELS: Record<VideoOperationProfileId, string> = {
  'dmx.wan2.7.text-to-video.v1': 'DMXAPI Wan 2.7 文生视频',
  'dmx.wan2.7.first-frame-to-video.v1': 'DMXAPI Wan 2.7 首帧生视频',
  'dmx.wan2.7.first-last-frame-to-video.v1': 'DMXAPI Wan 2.7 首尾帧生视频',
  'dmx.wan2.7.video-continuation.v1': 'DMXAPI Wan 2.7 视频续写',
  'dmx.wan2.7.storyboard-grid-to-video.v1': 'DMXAPI Wan 2.7 宫格故事板',
  'dmx.wan2.7.multi-subject-reference-to-video.v1': 'DMXAPI Wan 2.7 多主体参考',
  'dmx.wan2.6.text-to-video.v1': 'DMXAPI Wan 2.6 文生视频',
  'dmx.wan2.6.first-frame-to-video.v1': 'DMXAPI Wan 2.6 首帧生视频',
  'dmx.kling-v2.6.text-to-video.v1': 'DMXAPI Kling v2.6 文生视频',
  'dmx.kling-v2.6.first-frame-to-video.v1': 'DMXAPI Kling v2.6 首帧生视频',
  'dmx.kling-v2.6.first-last-frame-to-video.v1': 'DMXAPI Kling v2.6 首尾帧生视频',
  'dmx.kling-v3.text-to-video.v1': 'DMXAPI Kling v3 文生视频',
  'dmx.kling-v3.first-frame-to-video.v1': 'DMXAPI Kling v3 首帧生视频',
  'dmx.kling-v3.first-last-frame-to-video.v1': 'DMXAPI Kling v3 首尾帧生视频',
  'dmx.kling-v3.subject-control-image-to-video.v1': 'DMXAPI Kling v3 主体控制图生视频',
  'dmx.kling-v3.multi-shot-image-to-video.v1': 'DMXAPI Kling v3 多镜头图生视频',
  'dmx.vidu-q3.text-to-video.v1': 'DMXAPI Vidu Q3 文生视频',
  'dmx.vidu-q3.image-to-video.v1': 'DMXAPI Vidu Q3 图生视频',
  'dmx.vidu-q3.first-last-frame-to-video.v1': 'DMXAPI Vidu Q3 首尾帧生视频',
  'dmx.vidu-q2-pro.first-last-frame-to-video.v1': 'DMXAPI Vidu Q2 Pro 首尾帧生视频',
  'dmx.vidu-q2-ctv.reference-to-video.v1': 'DMXAPI Vidu Q2 CTV 多图参考生视频',
  'dmx.minimax-hailuo-02.text-to-video.v1': 'DMXAPI MiniMax Hailuo 02 文生视频',
  'dmx.minimax-hailuo-02.first-frame-to-video.v1': 'DMXAPI MiniMax Hailuo 02 首帧生视频',
  'dmx.minimax-hailuo-02.first-last-frame-to-video.v1': 'DMXAPI MiniMax Hailuo 02 首尾帧生视频',
  'dmx.minimax-hailuo-2.3.text-to-video.v1': 'DMXAPI MiniMax Hailuo 2.3 文生视频',
  'dmx.minimax-hailuo-2.3.first-frame-to-video.v1': 'DMXAPI MiniMax Hailuo 2.3 首帧生视频',
  'dmx.minimax-hailuo-2.3-fast.first-frame-to-video.v1':
    'DMXAPI MiniMax Hailuo 2.3 Fast 首帧生视频',
  'dmx.seedance-1.5.text-to-video.v1': 'DMXAPI Seedance 1.5 文生视频',
  'dmx.seedance-1.5.first-frame-to-video.v1': 'DMXAPI Seedance 1.5 首帧生视频',
  'dmx.seedance-1.5.first-last-frame-to-video.v1': 'DMXAPI Seedance 1.5 首尾帧生视频',
  'dmx.seedance-2.0.text-to-video.v1': 'DMXAPI Seedance 2.0 文生视频',
  'dmx.seedance-2.0-fast.text-to-video.v1': 'DMXAPI Seedance 2.0 Fast 文生视频',
  'dmx.seedance-2.0.first-frame-to-video.v1': 'DMXAPI Seedance 2.0 首帧生视频',
  'dmx.seedance-2.0-fast.first-frame-to-video.v1': 'DMXAPI Seedance 2.0 Fast 首帧生视频',
  'dmx.seedance-2.0.first-last-frame-to-video.v1': 'DMXAPI Seedance 2.0 首尾帧生视频',
  'dmx.seedance-2.0-fast.first-last-frame-to-video.v1': 'DMXAPI Seedance 2.0 Fast 首尾帧生视频',
  'dmx.seedance-2.0.reference-to-video.v1': 'DMXAPI Seedance 2.0 多模态参考生视频',
  'dmx.seedance-2.0-fast.reference-to-video.v1': 'DMXAPI Seedance 2.0 Fast 多模态参考生视频',
  'dmx.seedance-2.0.video-edit.v1': 'DMXAPI Seedance 2.0 视频编辑',
  'dmx.seedance-2.0-fast.video-edit.v1': 'DMXAPI Seedance 2.0 Fast 视频编辑',
  'dmx.seedance-2.0.video-extend.v1': 'DMXAPI Seedance 2.0 视频延长',
  'dmx.seedance-2.0-fast.video-extend.v1': 'DMXAPI Seedance 2.0 Fast 视频延长',
};

export const AUDIO_OPERATION_PROFILE_LABELS: Record<AudioOperationProfileId, string> = {
  'dmx.music-2.0.generate.sync.v1': 'Music 2.0 同步生成',
  'dmx.music-2.0.generate.stream.v1': 'Music 2.0 流式生成',
  'dmx.music-2.5.generate.sync.v1': 'Music 2.5 同步生成',
  'dmx.music-2.5.generate.stream.v1': 'Music 2.5 流式生成',
  'dmx.music-2.6.generate.sync.v1': 'Music 2.6 同步生成',
  'dmx.lyrics.generate.v1': '歌词生成',
};

export const MODEL_AUTH_STRATEGY_LABELS: Record<ModelInvocationAuthStrategy, string> = {
  bearer: 'Bearer Token',
  'raw-authorization': 'Authorization Token',
  'authorization-token': 'Authorization Token',
  'x-goog-api-key': 'x-goog-api-key',
  'x-api-key': 'x-api-key',
  'query-key': 'URL key 参数',
};

export const DMX_GPT_IMAGE_TEXT_TO_IMAGE_OPERATION =
  dmxGptImageTextToImageOperation as ModelOperationEndpoint;

export const DMX_GPT_IMAGE_EDIT_OPERATION: ModelOperationEndpoint = {
  profileId: 'openai.images.edit.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/images/edits',
  authStrategy: 'bearer',
  contentType: 'multipart/form-data',
  requestBodyType: 'openai_images_multipart',
  responseType: 'image_url_or_b64',
};

export const DMX_RESPONSES_IMAGE_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.responses-image.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/responses',
  authStrategy: 'bearer',
  contentType: 'application/json',
  requestBodyType: 'dmx_responses_json',
  responseType: 'response_output_image',
};

const DMX_SEEDREAM_IMAGES_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.seedream.images-generate.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/images/generations',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'openai_images_json',
  responseType: 'image_url_or_b64',
};

/** Image models whose settings record differs only in address, sign-in and body type. */
const DMX_PLAIN_IMAGE_OPERATIONS: Partial<Record<ImageOperationProfileId, Pick<ModelOperationEndpoint, 'path' | 'authStrategy' | 'contentType'>>> = {
  'dmx.mai.images-generate.v1': { path: '/mai/v1/images/generations', authStrategy: 'bearer', contentType: 'application/json' },
  'dmx.mai.images-edit.v1': { path: '/mai/v1/images/edits', authStrategy: 'bearer', contentType: 'multipart/form-data' },
  'dmx.ark.images-generate.v3': { path: '/api/v3/images/generations', authStrategy: 'raw-authorization', contentType: 'application/json' },
  'dmx.images-json.generate.v1': { path: '/images/generations', authStrategy: 'raw-authorization', contentType: 'application/json' },
  'dmx.images-json.edit.v1': { path: '/images/edits', authStrategy: 'raw-authorization', contentType: 'application/json' },
  'dmx.images-json.reference.v1': { path: '/images/generations', authStrategy: 'bearer', contentType: 'application/json' },
};

const DMX_SEEDREAM_RESPONSES_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.seedream.responses-image.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_seedream_image_json',
  responseType: 'response_output_image',
};

const DMX_WAN_RESPONSES_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.wan.responses-image.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_wan_image_json',
  responseType: 'response_output_image',
};

const DMX_QWEN_IMAGES_GENERATION_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.qwen.images-generate.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/images/generations',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_qwen_legacy_image_json',
  responseType: 'qwen_legacy_image_results',
};

const DMX_QWEN_IMAGES_EDIT_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.qwen.images-edit.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/images/edits',
  authStrategy: 'raw-authorization',
  contentType: 'multipart/form-data',
  requestBodyType: 'openai_images_multipart',
  responseType: 'image_url_or_b64',
};

const DMX_QWEN_RESPONSES_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.qwen.responses-image.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_qwen_image_json',
  responseType: 'response_output_image',
};

const DMX_Z_IMAGE_RESPONSES_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.z-image.responses-image.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/responses',
  authStrategy: 'bearer',
  contentType: 'application/json',
  requestBodyType: 'dmx_z_image_json',
  responseType: 'response_output_image',
};

export const DMX_CHAT_IMAGE_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.chat-image.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/chat/completions',
  authStrategy: 'bearer',
  contentType: 'application/json',
  requestBodyType: 'dmx_chat_image_json',
  responseType: 'chat_output_image',
};

export const DMX_MUSIC_GENERATION_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.music.generate.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_music_generation_json',
  responseType: 'dmx_music_audio',
};

export const DMX_MUSIC_2_0_SYNC_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.music-2.0.generate.sync.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_music_2_0_generation_json',
  responseType: 'dmx_music_audio',
};

export const DMX_MUSIC_2_0_STREAM_OPERATION: ModelOperationEndpoint = {
  ...DMX_MUSIC_2_0_SYNC_OPERATION,
  profileId: 'dmx.music-2.0.generate.stream.v1',
  executionMode: 'stream',
  responseType: 'dmx_music_audio_sse',
};

export const DMX_MUSIC_2_5_SYNC_OPERATION: ModelOperationEndpoint = {
  ...DMX_MUSIC_2_0_SYNC_OPERATION,
  profileId: 'dmx.music-2.5.generate.sync.v1',
  requestBodyType: 'dmx_music_2_5_generation_json',
};

export const DMX_MUSIC_2_5_STREAM_OPERATION: ModelOperationEndpoint = {
  ...DMX_MUSIC_2_5_SYNC_OPERATION,
  profileId: 'dmx.music-2.5.generate.stream.v1',
  executionMode: 'stream',
  responseType: 'dmx_music_audio_sse',
};

export const DMX_MUSIC_2_6_SYNC_OPERATION: ModelOperationEndpoint = {
  ...DMX_MUSIC_2_0_SYNC_OPERATION,
  profileId: 'dmx.music-2.6.generate.sync.v1',
  requestBodyType: 'dmx_music_2_6_generation_json',
};

export const DMX_LYRIC_GENERATION_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.lyrics.generate.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_lyrics_generation_json',
  responseType: 'dmx_lyrics_text',
};

export const DMX_VIDU_Q3_TEXT_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.vidu-q3.text-to-video.v1',
  executionMode: 'async_job',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_vidu_q3_submit_json',
  responseType: 'dmx_vidu_q3_task',
  task: {
    query: {
      method: 'POST',
      path: '/responses',
      authStrategy: 'raw-authorization',
      contentType: 'application/json',
      requestBodyType: 'dmx_vidu_q3_query_json',
      responseType: 'dmx_vidu_q3_sse',
    },
  },
};

export const DMX_VIDU_Q3_IMAGE_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_VIDU_Q3_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.vidu-q3.image-to-video.v1',
  requestBodyType: 'dmx_vidu_q3_image_submit_json',
  task: cloneTaskOperationSet(DMX_VIDU_Q3_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_VIDU_Q3_FIRST_LAST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_VIDU_Q3_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.vidu-q3.first-last-frame-to-video.v1',
  requestBodyType: 'dmx_vidu_q3_first_last_frame_submit_json',
  task: cloneTaskOperationSet(DMX_VIDU_Q3_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_VIDU_Q2_PRO_FIRST_LAST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.vidu-q2-pro.first-last-frame-to-video.v1',
  executionMode: 'async_job',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_vidu_q2_pro_first_last_frame_submit_json',
  responseType: 'dmx_vidu_q2_task',
  task: {
    query: {
      method: 'POST',
      path: '/responses',
      authStrategy: 'raw-authorization',
      contentType: 'application/json',
      requestBodyType: 'dmx_vidu_q2_query_json',
      responseType: 'dmx_vidu_q2_sse',
    },
  },
};

export const DMX_VIDU_Q2_CTV_REFERENCE_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_VIDU_Q2_PRO_FIRST_LAST_FRAME_TO_VIDEO_OPERATION,
  profileId: 'dmx.vidu-q2-ctv.reference-to-video.v1',
  requestBodyType: 'dmx_vidu_q2_ctv_reference_submit_json',
  task: cloneTaskOperationSet(DMX_VIDU_Q2_PRO_FIRST_LAST_FRAME_TO_VIDEO_OPERATION.task!),
};

const DMX_MINIMAX_HAILUO_QUERY_OPERATION: ModelTaskOperationEndpoint = {
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_minimax_hailuo_query_json',
  responseType: 'dmx_minimax_hailuo_query_result',
};

const DMX_MINIMAX_HAILUO_GET_OPERATION: ModelTaskOperationEndpoint = {
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_minimax_hailuo_get_json',
  responseType: 'dmx_minimax_hailuo_file_result',
};

export const DMX_MINIMAX_HAILUO_02_TEXT_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.minimax-hailuo-02.text-to-video.v1',
  executionMode: 'async_job',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_minimax_hailuo_02_text_submit_json',
  responseType: 'dmx_minimax_hailuo_task',
  task: {
    query: { ...DMX_MINIMAX_HAILUO_QUERY_OPERATION },
    download: { ...DMX_MINIMAX_HAILUO_GET_OPERATION },
  },
};

export const DMX_MINIMAX_HAILUO_02_FIRST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_MINIMAX_HAILUO_02_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.minimax-hailuo-02.first-frame-to-video.v1',
  requestBodyType: 'dmx_minimax_hailuo_02_first_frame_submit_json',
  task: cloneTaskOperationSet(DMX_MINIMAX_HAILUO_02_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_MINIMAX_HAILUO_02_FIRST_LAST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_MINIMAX_HAILUO_02_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.minimax-hailuo-02.first-last-frame-to-video.v1',
  requestBodyType: 'dmx_minimax_hailuo_02_first_last_frame_submit_json',
  task: cloneTaskOperationSet(DMX_MINIMAX_HAILUO_02_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_MINIMAX_HAILUO_2_3_TEXT_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_MINIMAX_HAILUO_02_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.minimax-hailuo-2.3.text-to-video.v1',
  requestBodyType: 'dmx_minimax_hailuo_2_3_text_submit_json',
  task: cloneTaskOperationSet(DMX_MINIMAX_HAILUO_02_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_MINIMAX_HAILUO_2_3_FIRST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_MINIMAX_HAILUO_02_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.minimax-hailuo-2.3.first-frame-to-video.v1',
  requestBodyType: 'dmx_minimax_hailuo_2_3_first_frame_submit_json',
  task: cloneTaskOperationSet(DMX_MINIMAX_HAILUO_02_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_MINIMAX_HAILUO_2_3_FAST_FIRST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_MINIMAX_HAILUO_02_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.minimax-hailuo-2.3-fast.first-frame-to-video.v1',
  requestBodyType: 'dmx_minimax_hailuo_2_3_fast_first_frame_submit_json',
  task: cloneTaskOperationSet(DMX_MINIMAX_HAILUO_02_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_KLING_V3_TEXT_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.kling-v3.text-to-video.v1',
  executionMode: 'async_job',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_kling_v3_text_submit_json',
  responseType: 'dmx_kling_v3_responses_task',
  task: {
    query: {
      method: 'POST',
      path: '/responses',
      authStrategy: 'raw-authorization',
      contentType: 'application/json',
      requestBodyType: 'dmx_kling_v3_query_json',
      responseType: 'dmx_kling_v3_responses_result',
    },
  },
};

export const DMX_KLING_V3_FIRST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_KLING_V3_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.kling-v3.first-frame-to-video.v1',
  requestBodyType: 'dmx_kling_v3_first_frame_submit_json',
  task: cloneTaskOperationSet(DMX_KLING_V3_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_KLING_V3_FIRST_LAST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_KLING_V3_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.kling-v3.first-last-frame-to-video.v1',
  requestBodyType: 'dmx_kling_v3_first_last_frame_submit_json',
  task: cloneTaskOperationSet(DMX_KLING_V3_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_KLING_V3_SUBJECT_CONTROL_IMAGE_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_KLING_V3_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.kling-v3.subject-control-image-to-video.v1',
  requestBodyType: 'dmx_kling_v3_subject_control_submit_json',
  task: cloneTaskOperationSet(DMX_KLING_V3_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_KLING_V3_MULTI_SHOT_IMAGE_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_KLING_V3_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.kling-v3.multi-shot-image-to-video.v1',
  requestBodyType: 'dmx_kling_v3_multi_shot_image_submit_json',
  task: cloneTaskOperationSet(DMX_KLING_V3_TEXT_TO_VIDEO_OPERATION.task!),
};

const DMX_KLING_V2_6_TEXT_QUERY_OPERATION: ModelTaskOperationEndpoint = {
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_kling_v2_6_text_query_json',
  responseType: 'dmx_kling_v2_6_text_sse',
};

const DMX_KLING_V2_6_IMAGE_QUERY_OPERATION: ModelTaskOperationEndpoint = {
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_kling_v2_6_image_query_json',
  responseType: 'dmx_kling_v2_6_image_sse',
};

export const DMX_KLING_V2_6_TEXT_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.kling-v2.6.text-to-video.v1',
  executionMode: 'async_job',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_kling_v2_6_text_submit_json',
  responseType: 'dmx_kling_v2_6_task',
  task: { query: { ...DMX_KLING_V2_6_TEXT_QUERY_OPERATION } },
};

export const DMX_KLING_V2_6_FIRST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.kling-v2.6.first-frame-to-video.v1',
  executionMode: 'async_job',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_kling_v2_6_first_frame_submit_json',
  responseType: 'dmx_kling_v2_6_task',
  task: { query: { ...DMX_KLING_V2_6_IMAGE_QUERY_OPERATION } },
};

export const DMX_KLING_V2_6_FIRST_LAST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_KLING_V2_6_FIRST_FRAME_TO_VIDEO_OPERATION,
  profileId: 'dmx.kling-v2.6.first-last-frame-to-video.v1',
  requestBodyType: 'dmx_kling_v2_6_first_last_frame_submit_json',
  task: cloneTaskOperationSet(DMX_KLING_V2_6_FIRST_FRAME_TO_VIDEO_OPERATION.task!),
};

const DMX_WAN_2_6_QUERY_OPERATION: ModelTaskOperationEndpoint = {
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_wan_2_6_query_json',
  responseType: 'dmx_wan_2_6_responses_result',
};

export const DMX_WAN_2_6_TEXT_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.wan2.6.text-to-video.v1',
  executionMode: 'async_job',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_wan_2_6_text_submit_json',
  responseType: 'dmx_wan_2_6_responses_task',
  task: { query: { ...DMX_WAN_2_6_QUERY_OPERATION } },
};

export const DMX_WAN_2_6_FIRST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_WAN_2_6_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.wan2.6.first-frame-to-video.v1',
  requestBodyType: 'dmx_wan_2_6_first_frame_submit_json',
  task: cloneTaskOperationSet(DMX_WAN_2_6_TEXT_TO_VIDEO_OPERATION.task!),
};

const DMX_WAN_2_7_QUERY_OPERATION: ModelTaskOperationEndpoint = {
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_wan_2_7_query_json',
  responseType: 'dmx_wan_2_7_responses_result',
};

export const DMX_WAN_2_7_TEXT_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.wan2.7.text-to-video.v1',
  executionMode: 'async_job',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_wan_2_7_text_submit_json',
  responseType: 'dmx_wan_2_7_responses_task',
  task: { query: { ...DMX_WAN_2_7_QUERY_OPERATION } },
};

export const DMX_WAN_2_7_FIRST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_WAN_2_7_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.wan2.7.first-frame-to-video.v1',
  requestBodyType: 'dmx_wan_2_7_first_frame_submit_json',
  task: cloneTaskOperationSet(DMX_WAN_2_7_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_WAN_2_7_FIRST_LAST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_WAN_2_7_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.wan2.7.first-last-frame-to-video.v1',
  requestBodyType: 'dmx_wan_2_7_first_last_frame_submit_json',
  task: cloneTaskOperationSet(DMX_WAN_2_7_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_WAN_2_7_VIDEO_CONTINUATION_OPERATION: ModelOperationEndpoint = {
  ...DMX_WAN_2_7_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.wan2.7.video-continuation.v1',
  requestBodyType: 'dmx_wan_2_7_video_continuation_submit_json',
  task: cloneTaskOperationSet(DMX_WAN_2_7_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_WAN_2_7_STORYBOARD_GRID_OPERATION: ModelOperationEndpoint = {
  ...DMX_WAN_2_7_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.wan2.7.storyboard-grid-to-video.v1',
  requestBodyType: 'dmx_wan_2_7_storyboard_grid_submit_json',
  task: cloneTaskOperationSet(DMX_WAN_2_7_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_WAN_2_7_MULTI_SUBJECT_REFERENCE_OPERATION: ModelOperationEndpoint = {
  ...DMX_WAN_2_7_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.wan2.7.multi-subject-reference-to-video.v1',
  requestBodyType: 'dmx_wan_2_7_multi_subject_reference_submit_json',
  task: cloneTaskOperationSet(DMX_WAN_2_7_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.seedance-2.0.text-to-video.v1',
  executionMode: 'async_job',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_seedance_2_0_submit_json',
  responseType: 'dmx_seedance_2_0_task',
  task: {
    query: {
      method: 'POST',
      path: '/responses',
      authStrategy: 'bearer',
      contentType: 'application/json',
      requestBodyType: 'dmx_seedance_2_0_query_json',
      responseType: 'dmx_seedance_2_0_result',
    },
  },
};

export const DMX_SEEDANCE_1_5_TEXT_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.seedance-1.5.text-to-video.v1',
  executionMode: 'async_job',
  method: 'POST',
  path: '/responses',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_seedance_1_5_submit_json',
  responseType: 'dmx_seedance_1_5_task',
  task: {
    query: {
      method: 'POST',
      path: '/responses',
      authStrategy: 'raw-authorization',
      contentType: 'application/json',
      requestBodyType: 'dmx_seedance_1_5_query_json',
      responseType: 'dmx_seedance_1_5_sse',
    },
  },
};

export const DMX_SEEDANCE_1_5_FIRST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_1_5_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.seedance-1.5.first-frame-to-video.v1',
  requestBodyType: 'dmx_seedance_1_5_first_frame_submit_json',
  task: cloneTaskOperationSet(DMX_SEEDANCE_1_5_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_1_5_FIRST_LAST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_1_5_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.seedance-1.5.first-last-frame-to-video.v1',
  requestBodyType: 'dmx_seedance_1_5_first_last_frame_submit_json',
  task: cloneTaskOperationSet(DMX_SEEDANCE_1_5_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_2_0_FAST_TEXT_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.seedance-2.0-fast.text-to-video.v1',
  task: cloneTaskOperationSet(DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_2_0_FIRST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.seedance-2.0.first-frame-to-video.v1',
  requestBodyType: 'dmx_seedance_2_0_first_frame_submit_json',
  task: cloneTaskOperationSet(DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_2_0_FAST_FIRST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_2_0_FIRST_FRAME_TO_VIDEO_OPERATION,
  profileId: 'dmx.seedance-2.0-fast.first-frame-to-video.v1',
  authStrategy: 'bearer',
  task: cloneTaskOperationSet(DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_2_0_FIRST_LAST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.seedance-2.0.first-last-frame-to-video.v1',
  requestBodyType: 'dmx_seedance_2_0_first_last_frame_submit_json',
  task: cloneTaskOperationSet(DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_2_0_FAST_FIRST_LAST_FRAME_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_2_0_FIRST_LAST_FRAME_TO_VIDEO_OPERATION,
  profileId: 'dmx.seedance-2.0-fast.first-last-frame-to-video.v1',
  authStrategy: 'bearer',
  task: cloneTaskOperationSet(DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_2_0_REFERENCE_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.seedance-2.0.reference-to-video.v1',
  requestBodyType: 'dmx_seedance_2_0_reference_submit_json',
  task: cloneTaskOperationSet(DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_2_0_FAST_REFERENCE_TO_VIDEO_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_2_0_REFERENCE_TO_VIDEO_OPERATION,
  profileId: 'dmx.seedance-2.0-fast.reference-to-video.v1',
  authStrategy: 'bearer',
  task: cloneTaskOperationSet(DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_2_0_VIDEO_EDIT_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.seedance-2.0.video-edit.v1',
  requestBodyType: 'dmx_seedance_2_0_video_edit_submit_json',
  task: cloneTaskOperationSet(DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_2_0_FAST_VIDEO_EDIT_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_2_0_VIDEO_EDIT_OPERATION,
  profileId: 'dmx.seedance-2.0-fast.video-edit.v1',
  authStrategy: 'bearer',
  task: cloneTaskOperationSet(DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_2_0_VIDEO_EXTEND_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION,
  profileId: 'dmx.seedance-2.0.video-extend.v1',
  requestBodyType: 'dmx_seedance_2_0_video_extend_submit_json',
  task: cloneTaskOperationSet(DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION.task!),
};

export const DMX_SEEDANCE_2_0_FAST_VIDEO_EXTEND_OPERATION: ModelOperationEndpoint = {
  ...DMX_SEEDANCE_2_0_VIDEO_EXTEND_OPERATION,
  profileId: 'dmx.seedance-2.0-fast.video-extend.v1',
  task: cloneTaskOperationSet(DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION.task!),
};

const UNCONFIGURED_VIDEO_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.video.generate.v1',
  executionMode: 'async_job',
  method: 'POST',
  path: '',
  authStrategy: 'raw-authorization',
  contentType: 'application/json',
  requestBodyType: 'dmx_vidu_q3_submit_json',
  responseType: 'dmx_vidu_q3_task',
};

const UNCONFIGURED_IMAGE_OPERATION: ModelOperationEndpoint = {
  profileId: 'dmx.responses-image.v1',
  executionMode: 'sync',
  method: 'POST',
  path: '',
  authStrategy: 'bearer',
  contentType: 'application/json',
  requestBodyType: 'dmx_responses_image_json',
  responseType: 'response_output_image',
};

export interface ModelOperationContext {
  providerProfileId?: ProviderProfileId;
  remoteModelId?: string;
  operationProfileId?: ReasoningOperationProfileId;
  imageOperationProfileId?: ImageOperationProfileId;
  videoOperationProfileId?: VideoOperationProfileId;
  audioOperationProfileId?: AudioOperationProfileId;
  authStrategy?: ModelInvocationAuthStrategy;
}

export function imageOperationProfileForModel(
  functionTag: ModelFunctionTag,
  context: ModelOperationContext = {},
): ImageOperationProfileId | 'needs_protocol_review' {
  const exactRemoteModelId = context.remoteModelId?.trim() ?? '';
  const productOperation = functionTag === 'text_to_image'
    ? 'text-to-image'
    : ['image_edit', 'image_fusion'].includes(functionTag)
      ? 'image-edit'
      : null;
  if (productOperation) {
    const binding = resolveDmxImageBinding(exactRemoteModelId, productOperation);
    if (binding && binding.disposition === 'product-target') {
      return binding.apiOperationProfileId as ImageOperationProfileId;
    }
  }
  if (DMX_IMAGE_EXACT_MODELS.some((model) => model.exactRemoteModelId.toLowerCase() === exactRemoteModelId.toLowerCase())) return 'needs_protocol_review';
  if (exactRemoteModelId && isCustomReskinImageProfileId(context.imageOperationProfileId)) {
    return context.imageOperationProfileId;
  }
  const remoteModelId = exactRemoteModelId.toLowerCase();
  if (!remoteModelId) return 'needs_protocol_review';

  if (isGeminiImageModel(remoteModelId, functionTag)) {
    return 'gemini.generate-content-image.v1beta';
  }

  if (isSeedream5ResponsesModel(remoteModelId, functionTag)) {
    return 'dmx.seedream.responses-image.v1';
  }

  if (isSeedream4ImagesModel(remoteModelId, functionTag)) {
    return 'dmx.seedream.images-generate.v1';
  }

  if (isWanResponsesImageModel(remoteModelId, functionTag)) {
    return 'dmx.wan.responses-image.v1';
  }

  if (isQwenLegacyGenerationModel(remoteModelId, functionTag)) {
    return 'dmx.qwen.images-generate.v1';
  }

  if (isQwenLegacyEditModel(remoteModelId, functionTag)) return 'dmx.qwen.images-edit.v1';

  if (isQwenResponsesImageModel(remoteModelId, functionTag)) {
    return 'dmx.qwen.responses-image.v1';
  }

  if (remoteModelId === 'z-image-turbo' && functionTag === 'text_to_image') {
    return 'dmx.z-image.responses-image.v1';
  }

  if (isOpenAiImagesEditModel(remoteModelId, functionTag)) return 'openai.images.edit.v1';

  if (isOpenAiImagesGenerationModel(remoteModelId, functionTag)) {
    return 'openai.images.generate.v1';
  }

  return 'needs_protocol_review';
}

export function imageOperationForModel(
  functionTag: ModelFunctionTag,
  context: ModelOperationContext = {},
): ModelOperationEndpoint {
  const profileId = imageOperationProfileForModel(functionTag, context);
  if (profileId === 'gemini.generate-content-image.v1beta') {
    return {
      profileId,
      executionMode: 'sync',
      method: 'POST',
      path: `/v1beta/models/${context.remoteModelId?.trim() || ':model'}:generateContent`,
      authStrategy: 'x-goog-api-key',
      contentType: 'application/json',
      requestBodyType: 'gemini_generate_content_json',
      responseType: 'gemini_image_parts',
    };
  }
  const plain = profileId === 'needs_protocol_review' ? undefined : DMX_PLAIN_IMAGE_OPERATIONS[profileId];
  if (plain && profileId !== 'needs_protocol_review') {
    return {
      profileId,
      executionMode: 'sync',
      method: 'POST',
      ...plain,
      requestBodyType: plain.contentType === 'multipart/form-data' ? 'openai_images_multipart' : 'openai_images_json',
      responseType: 'image_url_or_b64',
    };
  }
  if (profileId === 'dmx.chat-image.v1') return cloneOperation(DMX_CHAT_IMAGE_OPERATION);
  if (profileId === 'dmx.responses-image.v1') return cloneOperation(DMX_RESPONSES_IMAGE_OPERATION);
  if (profileId === 'dmx.seedream.images-generate.v1') {
    return cloneOperation(DMX_SEEDREAM_IMAGES_OPERATION);
  }
  if (profileId === 'dmx.seedream.responses-image.v1') {
    return cloneOperation(DMX_SEEDREAM_RESPONSES_OPERATION);
  }
  if (profileId === 'dmx.wan.responses-image.v1') {
    return cloneOperation(DMX_WAN_RESPONSES_OPERATION);
  }
  if (profileId === 'dmx.qwen.images-generate.v1') {
    return cloneOperation(DMX_QWEN_IMAGES_GENERATION_OPERATION);
  }
  if (profileId === 'dmx.qwen.images-edit.v1') {
    return cloneOperation(DMX_QWEN_IMAGES_EDIT_OPERATION);
  }
  if (profileId === 'dmx.qwen.responses-image.v1') {
    return cloneOperation(DMX_QWEN_RESPONSES_OPERATION);
  }
  if (profileId === 'dmx.z-image.responses-image.v1') {
    return cloneOperation(DMX_Z_IMAGE_RESPONSES_OPERATION);
  }
  if (profileId === 'openai.images.edit.v1') return cloneOperation(DMX_GPT_IMAGE_EDIT_OPERATION);
  if (profileId === 'openai.images.generate.v1') {
    return cloneOperation(DMX_GPT_IMAGE_TEXT_TO_IMAGE_OPERATION);
  }
  return cloneOperation(UNCONFIGURED_IMAGE_OPERATION);
}

export function requiresProtocolReviewForOperation(operation: ModelOperationEndpoint) {
  return !operation.path.trim();
}

export function videoOperationProfilesForFunctionTag(
  functionTag: ModelFunctionTag,
  remoteModelId?: string,
): VideoOperationProfileId[] {
  const exactModelId = remoteModelId?.trim() ?? '';
  const modelId = exactModelId.toLowerCase();
  if (exactModelId === 'wan2.7-t2v-2026-06-12') {
    return functionTag === 'text_to_video' ? ['dmx.wan2.7.text-to-video.v1'] : [];
  }
  if (exactModelId === 'wan2.7-i2v-2026-04-25') {
    if (functionTag === 'image_to_video') return ['dmx.wan2.7.first-frame-to-video.v1'];
    if (functionTag === 'first_last_frame_video') {
      return ['dmx.wan2.7.first-last-frame-to-video.v1'];
    }
    if (functionTag === 'video_extend') return ['dmx.wan2.7.video-continuation.v1'];
    return [];
  }
  if (exactModelId === 'wan2.7-r2v-2026-06-12') {
    if (functionTag === 'storyboard_grid_video') {
      return ['dmx.wan2.7.storyboard-grid-to-video.v1'];
    }
    if (functionTag === 'multi_subject_reference_video') {
      return ['dmx.wan2.7.multi-subject-reference-to-video.v1'];
    }
    return [];
  }
  if (exactModelId === 'wan2.6-t2v') {
    return functionTag === 'text_to_video' ? ['dmx.wan2.6.text-to-video.v1'] : [];
  }
  if (exactModelId === 'wan2.6-i2v') {
    return functionTag === 'image_to_video' ? ['dmx.wan2.6.first-frame-to-video.v1'] : [];
  }
  if (exactModelId === 'kling-v2-6-text2video') {
    return functionTag === 'text_to_video' ? ['dmx.kling-v2.6.text-to-video.v1'] : [];
  }
  if (exactModelId === 'kling-v2-6-image2video') {
    if (functionTag === 'image_to_video') {
      return ['dmx.kling-v2.6.first-frame-to-video.v1'];
    }
    if (functionTag === 'first_last_frame_video') {
      return ['dmx.kling-v2.6.first-last-frame-to-video.v1'];
    }
    return [];
  }
  if (exactModelId === 'kling-v3') {
    if (functionTag === 'text_to_video') return ['dmx.kling-v3.text-to-video.v1'];
    if (functionTag === 'image_to_video') {
      return ['dmx.kling-v3.first-frame-to-video.v1'];
    }
    if (functionTag === 'first_last_frame_video') {
      return ['dmx.kling-v3.first-last-frame-to-video.v1'];
    }
    if (functionTag === 'subject_control_video') {
      return ['dmx.kling-v3.subject-control-image-to-video.v1'];
    }
    if (functionTag === 'multi_shot_image_video') {
      return ['dmx.kling-v3.multi-shot-image-to-video.v1'];
    }
    return [];
  }
  if (exactModelId === 'MiniMax-Hailuo-02') {
    if (functionTag === 'text_to_video') {
      return ['dmx.minimax-hailuo-02.text-to-video.v1'];
    }
    if (functionTag === 'image_to_video') {
      return ['dmx.minimax-hailuo-02.first-frame-to-video.v1'];
    }
    if (functionTag === 'first_last_frame_video') {
      return ['dmx.minimax-hailuo-02.first-last-frame-to-video.v1'];
    }
    return [];
  }
  if (exactModelId === 'MiniMax-Hailuo-2.3') {
    if (functionTag === 'text_to_video') {
      return ['dmx.minimax-hailuo-2.3.text-to-video.v1'];
    }
    if (functionTag === 'image_to_video') {
      return ['dmx.minimax-hailuo-2.3.first-frame-to-video.v1'];
    }
    return [];
  }
  if (exactModelId === 'MiniMax-Hailuo-2.3-Fast') {
    return functionTag === 'image_to_video'
      ? ['dmx.minimax-hailuo-2.3-fast.first-frame-to-video.v1']
      : [];
  }
  if (modelId === 'doubao-seedance-1-5-pro-responses') {
    if (functionTag === 'text_to_video') return ['dmx.seedance-1.5.text-to-video.v1'];
    if (functionTag === 'image_to_video') {
      return ['dmx.seedance-1.5.first-frame-to-video.v1'];
    }
    if (functionTag === 'first_last_frame_video') {
      return ['dmx.seedance-1.5.first-last-frame-to-video.v1'];
    }
    return [];
  }
  if (modelId === 'doubao-seedance-2-0-260128') {
    if (functionTag === 'text_to_video') return ['dmx.seedance-2.0.text-to-video.v1'];
    if (functionTag === 'image_to_video') {
      return ['dmx.seedance-2.0.first-frame-to-video.v1'];
    }
    if (functionTag === 'first_last_frame_video') {
      return ['dmx.seedance-2.0.first-last-frame-to-video.v1'];
    }
    if (functionTag === 'reference_to_video') {
      return ['dmx.seedance-2.0.reference-to-video.v1'];
    }
    if (functionTag === 'video_edit') return ['dmx.seedance-2.0.video-edit.v1'];
    if (functionTag === 'video_extend') return ['dmx.seedance-2.0.video-extend.v1'];
    return [];
  }
  if (modelId === 'doubao-seedance-2-0-fast-260128') {
    if (functionTag === 'text_to_video') return ['dmx.seedance-2.0-fast.text-to-video.v1'];
    if (functionTag === 'image_to_video') {
      return ['dmx.seedance-2.0-fast.first-frame-to-video.v1'];
    }
    if (functionTag === 'first_last_frame_video') {
      return ['dmx.seedance-2.0-fast.first-last-frame-to-video.v1'];
    }
    if (functionTag === 'reference_to_video') {
      return ['dmx.seedance-2.0-fast.reference-to-video.v1'];
    }
    if (functionTag === 'video_edit') return ['dmx.seedance-2.0-fast.video-edit.v1'];
    if (functionTag === 'video_extend') return ['dmx.seedance-2.0-fast.video-extend.v1'];
    return [];
  }
  if (modelId === 'viduq3-pro' && functionTag === 'image_to_video') {
    return ['dmx.vidu-q3.image-to-video.v1'];
  }
  if (modelId === 'viduq3-pro' && functionTag === 'first_last_frame_video') {
    return ['dmx.vidu-q3.first-last-frame-to-video.v1'];
  }
  if (modelId === 'viduq2-pro' && functionTag === 'first_last_frame_video') {
    return ['dmx.vidu-q2-pro.first-last-frame-to-video.v1'];
  }
  if (modelId === 'viduq2-ctv' && functionTag === 'reference_to_video') {
    return ['dmx.vidu-q2-ctv.reference-to-video.v1'];
  }
  if (functionTag !== 'text_to_video') return [];
  return isViduQ3TextToVideoModel(modelId) ? ['dmx.vidu-q3.text-to-video.v1'] : [];
}

export function defaultVideoOperationProfileForFunctionTag(
  functionTag: ModelFunctionTag,
  remoteModelId?: string,
): VideoOperationProfileId | undefined {
  return videoOperationProfilesForFunctionTag(functionTag, remoteModelId)[0];
}

export function audioOperationProfilesForModel(
  functionTag: ModelFunctionTag,
  remoteModelId?: string,
): AudioOperationProfileId[] {
  const modelId = normalizeExactAudioModelId(remoteModelId);
  if (functionTag === 'lyric_generation' && modelId === 'lyric_generation') {
    return ['dmx.lyrics.generate.v1'];
  }
  if (functionTag !== 'music_generation') return [];
  if (modelId === 'music-2.0') {
    return ['dmx.music-2.0.generate.sync.v1', 'dmx.music-2.0.generate.stream.v1'];
  }
  if (modelId === 'music-2.5') {
    return ['dmx.music-2.5.generate.sync.v1', 'dmx.music-2.5.generate.stream.v1'];
  }
  if (modelId === 'music-2.6') return ['dmx.music-2.6.generate.sync.v1'];
  return [];
}

export function defaultAudioOperationProfileForModel(
  functionTag: ModelFunctionTag,
  remoteModelId?: string,
) {
  return audioOperationProfilesForModel(functionTag, remoteModelId)[0];
}

export function audioOperationForProfile(
  profileId: AudioOperationProfileId,
): ModelOperationEndpoint {
  if (profileId === 'dmx.music-2.0.generate.sync.v1') {
    return cloneOperation(DMX_MUSIC_2_0_SYNC_OPERATION);
  }
  if (profileId === 'dmx.music-2.0.generate.stream.v1') {
    return cloneOperation(DMX_MUSIC_2_0_STREAM_OPERATION);
  }
  if (profileId === 'dmx.music-2.5.generate.sync.v1') {
    return cloneOperation(DMX_MUSIC_2_5_SYNC_OPERATION);
  }
  if (profileId === 'dmx.music-2.5.generate.stream.v1') {
    return cloneOperation(DMX_MUSIC_2_5_STREAM_OPERATION);
  }
  if (profileId === 'dmx.music-2.6.generate.sync.v1') {
    return cloneOperation(DMX_MUSIC_2_6_SYNC_OPERATION);
  }
  return cloneOperation(DMX_LYRIC_GENERATION_OPERATION);
}

export function videoOperationForProfile(
  profileId: VideoOperationProfileId,
): ModelOperationEndpoint {
  if (profileId === 'dmx.wan2.7.text-to-video.v1') {
    return cloneOperation(DMX_WAN_2_7_TEXT_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.wan2.7.first-frame-to-video.v1') {
    return cloneOperation(DMX_WAN_2_7_FIRST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.wan2.7.first-last-frame-to-video.v1') {
    return cloneOperation(DMX_WAN_2_7_FIRST_LAST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.wan2.7.video-continuation.v1') {
    return cloneOperation(DMX_WAN_2_7_VIDEO_CONTINUATION_OPERATION);
  }
  if (profileId === 'dmx.wan2.7.storyboard-grid-to-video.v1') {
    return cloneOperation(DMX_WAN_2_7_STORYBOARD_GRID_OPERATION);
  }
  if (profileId === 'dmx.wan2.7.multi-subject-reference-to-video.v1') {
    return cloneOperation(DMX_WAN_2_7_MULTI_SUBJECT_REFERENCE_OPERATION);
  }
  if (profileId === 'dmx.wan2.6.text-to-video.v1') {
    return cloneOperation(DMX_WAN_2_6_TEXT_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.wan2.6.first-frame-to-video.v1') {
    return cloneOperation(DMX_WAN_2_6_FIRST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.kling-v2.6.text-to-video.v1') {
    return cloneOperation(DMX_KLING_V2_6_TEXT_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.kling-v2.6.first-frame-to-video.v1') {
    return cloneOperation(DMX_KLING_V2_6_FIRST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.kling-v2.6.first-last-frame-to-video.v1') {
    return cloneOperation(DMX_KLING_V2_6_FIRST_LAST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.kling-v3.text-to-video.v1') {
    return cloneOperation(DMX_KLING_V3_TEXT_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.kling-v3.first-frame-to-video.v1') {
    return cloneOperation(DMX_KLING_V3_FIRST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.kling-v3.first-last-frame-to-video.v1') {
    return cloneOperation(DMX_KLING_V3_FIRST_LAST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.kling-v3.subject-control-image-to-video.v1') {
    return cloneOperation(DMX_KLING_V3_SUBJECT_CONTROL_IMAGE_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.kling-v3.multi-shot-image-to-video.v1') {
    return cloneOperation(DMX_KLING_V3_MULTI_SHOT_IMAGE_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.vidu-q3.text-to-video.v1') {
    return cloneOperation(DMX_VIDU_Q3_TEXT_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.vidu-q3.image-to-video.v1') {
    return cloneOperation(DMX_VIDU_Q3_IMAGE_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.vidu-q3.first-last-frame-to-video.v1') {
    return cloneOperation(DMX_VIDU_Q3_FIRST_LAST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.vidu-q2-pro.first-last-frame-to-video.v1') {
    return cloneOperation(DMX_VIDU_Q2_PRO_FIRST_LAST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.vidu-q2-ctv.reference-to-video.v1') {
    return cloneOperation(DMX_VIDU_Q2_CTV_REFERENCE_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.minimax-hailuo-02.text-to-video.v1') {
    return cloneOperation(DMX_MINIMAX_HAILUO_02_TEXT_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.minimax-hailuo-02.first-frame-to-video.v1') {
    return cloneOperation(DMX_MINIMAX_HAILUO_02_FIRST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.minimax-hailuo-02.first-last-frame-to-video.v1') {
    return cloneOperation(DMX_MINIMAX_HAILUO_02_FIRST_LAST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.minimax-hailuo-2.3.text-to-video.v1') {
    return cloneOperation(DMX_MINIMAX_HAILUO_2_3_TEXT_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.minimax-hailuo-2.3.first-frame-to-video.v1') {
    return cloneOperation(DMX_MINIMAX_HAILUO_2_3_FIRST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.minimax-hailuo-2.3-fast.first-frame-to-video.v1') {
    return cloneOperation(DMX_MINIMAX_HAILUO_2_3_FAST_FIRST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.seedance-1.5.text-to-video.v1') {
    return cloneOperation(DMX_SEEDANCE_1_5_TEXT_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.seedance-1.5.first-frame-to-video.v1') {
    return cloneOperation(DMX_SEEDANCE_1_5_FIRST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.seedance-1.5.first-last-frame-to-video.v1') {
    return cloneOperation(DMX_SEEDANCE_1_5_FIRST_LAST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.seedance-2.0.text-to-video.v1') {
    return cloneOperation(DMX_SEEDANCE_2_0_TEXT_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.seedance-2.0-fast.text-to-video.v1') {
    return cloneOperation(DMX_SEEDANCE_2_0_FAST_TEXT_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.seedance-2.0.first-frame-to-video.v1') {
    return cloneOperation(DMX_SEEDANCE_2_0_FIRST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.seedance-2.0-fast.first-frame-to-video.v1') {
    return cloneOperation(DMX_SEEDANCE_2_0_FAST_FIRST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.seedance-2.0.first-last-frame-to-video.v1') {
    return cloneOperation(DMX_SEEDANCE_2_0_FIRST_LAST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.seedance-2.0-fast.first-last-frame-to-video.v1') {
    return cloneOperation(DMX_SEEDANCE_2_0_FAST_FIRST_LAST_FRAME_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.seedance-2.0.reference-to-video.v1') {
    return cloneOperation(DMX_SEEDANCE_2_0_REFERENCE_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.seedance-2.0-fast.reference-to-video.v1') {
    return cloneOperation(DMX_SEEDANCE_2_0_FAST_REFERENCE_TO_VIDEO_OPERATION);
  }
  if (profileId === 'dmx.seedance-2.0.video-edit.v1') {
    return cloneOperation(DMX_SEEDANCE_2_0_VIDEO_EDIT_OPERATION);
  }
  if (profileId === 'dmx.seedance-2.0-fast.video-edit.v1') {
    return cloneOperation(DMX_SEEDANCE_2_0_FAST_VIDEO_EDIT_OPERATION);
  }
  if (profileId === 'dmx.seedance-2.0.video-extend.v1') {
    return cloneOperation(DMX_SEEDANCE_2_0_VIDEO_EXTEND_OPERATION);
  }
  if (profileId === 'dmx.seedance-2.0-fast.video-extend.v1') {
    return cloneOperation(DMX_SEEDANCE_2_0_FAST_VIDEO_EXTEND_OPERATION);
  }
  return cloneOperation(UNCONFIGURED_VIDEO_OPERATION);
}

export function defaultReasoningOperationProfileForProvider(
  providerProfileId?: ProviderProfileId,
): ReasoningOperationProfileId {
  if (providerProfileId === 'gemini') return 'gemini.generate-content.v1beta';
  if (providerProfileId === 'dmxapi') return 'openai.responses.v1';
  return 'openai.chat-completions.v1';
}

export function reasoningAuthStrategiesForProfile(
  profileId: ReasoningOperationProfileId,
): ModelInvocationAuthStrategy[] {
  if (profileId === 'gemini.generate-content.v1beta') return ['x-goog-api-key', 'query-key'];
  if (profileId === 'anthropic.messages.v1') return ['raw-authorization', 'x-api-key'];
  return ['raw-authorization', 'bearer'];
}

export function defaultReasoningAuthStrategy(
  profileId: ReasoningOperationProfileId,
  providerProfileId?: ProviderProfileId,
): ModelInvocationAuthStrategy {
  if (profileId === 'gemini.generate-content.v1beta') {
    return providerProfileId === 'dmxapi' ? 'query-key' : 'x-goog-api-key';
  }
  if (profileId === 'anthropic.messages.v1') {
    return providerProfileId === 'dmxapi' ? 'raw-authorization' : 'x-api-key';
  }
  return providerProfileId === 'dmxapi' ? 'raw-authorization' : 'bearer';
}

export function reasoningOperationForProfile(
  profileId: ReasoningOperationProfileId,
  context: ModelOperationContext = {},
): ModelOperationEndpoint {
  const authStrategy =
    context.authStrategy ?? defaultReasoningAuthStrategy(profileId, context.providerProfileId);
  const remoteModelId = context.remoteModelId?.trim() || ':model';

  if (profileId === 'openai.responses.v1') {
    return {
      profileId,
      executionMode: 'sync',
      method: 'POST',
      path: '/responses',
      authStrategy,
      contentType: 'application/json',
      requestBodyType: 'openai_responses_reasoning_json',
      responseType: 'openai_response_output_text',
    };
  }
  if (profileId === 'gemini.generate-content.v1beta') {
    return {
      profileId,
      executionMode: 'sync',
      method: 'POST',
      path: `/v1beta/models/${remoteModelId}:generateContent`,
      authStrategy,
      contentType: 'application/json',
      requestBodyType: 'gemini_reasoning_json',
      responseType: 'gemini_text_parts',
    };
  }
  if (profileId === 'anthropic.messages.v1') {
    return {
      profileId,
      executionMode: 'sync',
      method: 'POST',
      path: '/messages',
      authStrategy,
      contentType: 'application/json',
      requestBodyType: 'anthropic_messages_json',
      responseType: 'anthropic_content_blocks',
      requestDefaults: { max_tokens: 4096 },
    };
  }
  return {
    profileId,
    executionMode: 'sync',
    method: 'POST',
    path: '/chat/completions',
    authStrategy,
    contentType: 'application/json',
    requestBodyType: 'openai_chat_completions_json',
    responseType: 'openai_chat_message',
  };
}

export function modelOperationForFunctionTag(
  functionTag: ModelFunctionTag,
  context: ModelOperationContext = {},
): ModelOperationEndpoint {
  if (functionTag === 'reasoning') {
    const profileId =
      context.operationProfileId ??
      defaultReasoningOperationProfileForProvider(context.providerProfileId);
    return reasoningOperationForProfile(profileId, context);
  }

  if (
    functionTag === 'text_to_video' ||
    functionTag === 'image_to_video' ||
    functionTag === 'first_last_frame_video' ||
    functionTag === 'subject_control_video' ||
    functionTag === 'multi_shot_image_video' ||
    functionTag === 'reference_to_video' ||
    functionTag === 'video_edit' ||
    functionTag === 'video_extend' ||
    functionTag === 'storyboard_grid_video' ||
    functionTag === 'multi_subject_reference_video'
  ) {
    return context.videoOperationProfileId
      ? videoOperationForProfile(context.videoOperationProfileId)
      : cloneOperation(UNCONFIGURED_VIDEO_OPERATION);
  }

  if (
    functionTag === 'text_to_image' ||
    functionTag === 'image_edit' ||
    functionTag === 'image_fusion' ||
    functionTag === 'image_variation'
  ) {
    return imageOperationForModel(functionTag, context);
  }

  const audioProfile =
    context.audioOperationProfileId ??
    defaultAudioOperationProfileForModel(functionTag, context.remoteModelId);
  const operation = audioProfile
    ? audioOperationForProfile(audioProfile)
    : functionTag === 'music_generation' || functionTag === 'lyric_generation'
      ? { ...DMX_MUSIC_GENERATION_OPERATION, path: '' }
      : UNCONFIGURED_IMAGE_OPERATION;

  return cloneOperation(operation);
}

function isGeminiImageModel(remoteModelId: string, functionTag: ModelFunctionTag) {
  return (
    [
      'gemini-nano-banana-3',
      'gemini-nano-banana-2.1',
      'gemini-3.1-flash-image',
      'gemini-3.1-flash-lite-image',
      'gemini-3-pro-image',
      'gemini-2.5-flash-image',
    ].includes(remoteModelId) &&
    ['text_to_image', 'image_edit', 'image_fusion'].includes(functionTag)
  );
}

function isSeedream5ResponsesModel(remoteModelId: string, functionTag: ModelFunctionTag) {
  return (
    ['doubao-seedream-5-0-pro-260628', 'doubao-seedream-5.0-lite'].includes(remoteModelId) &&
    ['text_to_image', 'image_edit', 'image_fusion'].includes(functionTag)
  );
}

function isSeedream4ImagesModel(remoteModelId: string, functionTag: ModelFunctionTag) {
  return (
    ['doubao-seedream-4-5-251128', 'doubao-seedream-4-0-250828'].includes(remoteModelId) &&
    ['text_to_image', 'image_edit', 'image_fusion'].includes(functionTag)
  );
}

function isWanResponsesImageModel(remoteModelId: string, functionTag: ModelFunctionTag) {
  if (remoteModelId === 'wan2.6-t2i') return functionTag === 'text_to_image';
  return (
    ['wan2.6-image', 'wan2.7-image', 'wan2.7-image-pro'].includes(remoteModelId) &&
    ['text_to_image', 'image_edit'].includes(functionTag)
  );
}

function isQwenResponsesImageModel(remoteModelId: string, functionTag: ModelFunctionTag) {
  if (['qwen-image-max', 'qwen-image-plus-2026-01-09'].includes(remoteModelId)) {
    return functionTag === 'text_to_image';
  }
  if (['qwen-image-2.0', 'qwen-image-2.0-pro'].includes(remoteModelId)) {
    return ['text_to_image', 'image_edit', 'image_fusion'].includes(functionTag);
  }
  return (
    ['qwen-image-edit-max-2026-01-16', 'qwen-image-edit-plus-20260226'].includes(remoteModelId) &&
    ['image_edit', 'image_fusion'].includes(functionTag)
  );
}

function isQwenLegacyGenerationModel(remoteModelId: string, functionTag: ModelFunctionTag) {
  return remoteModelId === 'qwen-image' && functionTag === 'text_to_image';
}

function isQwenLegacyEditModel(remoteModelId: string, functionTag: ModelFunctionTag) {
  return remoteModelId === 'qwen-image-edit' && functionTag === 'image_edit';
}

function isOpenAiImagesEditModel(remoteModelId: string, functionTag: ModelFunctionTag) {
  return functionTag === 'image_edit' && ['gpt-image-1.5', 'gpt-image-2'].includes(remoteModelId);
}

function isOpenAiImagesGenerationModel(remoteModelId: string, functionTag: ModelFunctionTag) {
  if (functionTag !== 'text_to_image') return false;
  return ['gpt-image-1.5', 'gpt-image-2', 'gpt-image-2-ssvip'].includes(remoteModelId);
}

function normalizeExactAudioModelId(remoteModelId?: string) {
  return (remoteModelId?.trim().toLowerCase() ?? '')
    .replace(/\.music-generation$/, '')
    .replace(/\.text-to-music$/, '')
    .replace(/\.lyrics-generation$/, '');
}

function isViduQ3TextToVideoModel(remoteModelId?: string) {
  return /^viduq3(?:-|$)/.test(remoteModelId?.trim().toLowerCase() ?? '');
}

function cloneOperation(operation: ModelOperationEndpoint): ModelOperationEndpoint {
  return {
    ...operation,
    requestDefaults: operation.requestDefaults ? { ...operation.requestDefaults } : undefined,
    task: operation.task ? cloneTaskOperationSet(operation.task) : undefined,
  };
}

function cloneTaskOperationSet(task: ModelTaskOperationSet): ModelTaskOperationSet {
  return {
    query: { ...task.query },
    ...(task.result ? { result: { ...task.result } } : {}),
    ...(task.download ? { download: { ...task.download } } : {}),
    ...(task.cancel ? { cancel: { ...task.cancel } } : {}),
    ...(task.uploads ? { uploads: task.uploads.map((operation) => ({ ...operation })) } : {}),
  };
}

export function createInitialApiSettingsState(): ApiSettingsState {
  return {
    schemaVersion: API_SETTINGS_SCHEMA_VERSION,
    providers: [],
    defaultProviderId: null,
    pendingModels: [],
    modelIndexes: [],
    models: [],
    stateRevision: 0,
    secretPresenceByProvider: {},
    modelConnectionStates: {},
  };
}
