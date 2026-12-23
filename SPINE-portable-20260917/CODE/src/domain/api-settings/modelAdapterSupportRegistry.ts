import type {
  ModelCategory,
  ModelFunctionTag,
  ModelOperationProfileId,
  ModelVerificationState,
  ToolModelRecord,
} from './types';

export interface ModelAdapterSupportEntry {
  lane: ModelCategory;
  operationProfileId: ModelOperationProfileId;
  functionTags: readonly ModelFunctionTag[];
  verificationState: Extract<ModelVerificationState, 'fixture_verified'>;
}

export interface ModelAdapterSupportRegistryLike {
  find(model: ToolModelRecord): ModelAdapterSupportEntry | null;
  supports(model: ToolModelRecord): boolean;
}

const BUILTIN_ADAPTER_SUPPORT: readonly ModelAdapterSupportEntry[] = [
  support('reasoning_multimodal', 'openai.chat-completions.v1', ['reasoning']),
  support('reasoning_multimodal', 'openai.responses.v1', ['reasoning']),
  support('reasoning_multimodal', 'gemini.generate-content.v1beta', ['reasoning']),
  support('reasoning_multimodal', 'anthropic.messages.v1', ['reasoning']),
  support('image', 'openai.images.generate.v1', ['text_to_image']),
  support('image', 'openai.images.edit.v1', ['image_edit']),
  support('image', 'dmx.responses-image.v1', ['text_to_image', 'image_edit', 'image_fusion']),
  support('image', 'dmx.chat-image.v1', ['text_to_image', 'image_edit', 'image_fusion']),
  support('image', 'dmx.seedream.images-generate.v1', [
    'text_to_image',
    'image_edit',
    'image_fusion',
  ]),
  support('image', 'dmx.seedream.responses-image.v1', [
    'text_to_image',
    'image_edit',
    'image_fusion',
  ]),
  support('image', 'dmx.wan.responses-image.v1', ['text_to_image', 'image_edit']),
  support('image', 'dmx.qwen.images-generate.v1', ['text_to_image']),
  support('image', 'dmx.qwen.images-edit.v1', ['image_edit']),
  support('image', 'dmx.qwen.responses-image.v1', [
    'text_to_image',
    'image_edit',
    'image_fusion',
  ]),
  support('image', 'dmx.z-image.responses-image.v1', ['text_to_image']),
  support('image', 'dmx.mai.images-generate.v1', ['text_to_image']),
  support('image', 'dmx.mai.images-edit.v1', ['image_edit']),
  support('image', 'dmx.ark.images-generate.v3', ['text_to_image', 'image_edit']),
  support('image', 'dmx.images-json.generate.v1', ['text_to_image']),
  support('image', 'dmx.images-json.edit.v1', ['image_edit']),
  support('image', 'dmx.images-json.reference.v1', ['text_to_image', 'image_edit']),
  support('image', 'gemini.generate-content-image.v1beta', [
    'text_to_image',
    'image_edit',
    'image_fusion',
  ]),
  support('video', 'dmx.wan2.6.text-to-video.v1', ['text_to_video']),
  support('video', 'dmx.wan2.6.first-frame-to-video.v1', ['image_to_video']),
  support('video', 'dmx.wan2.7.text-to-video.v1', ['text_to_video']),
  support('video', 'dmx.wan2.7.first-frame-to-video.v1', ['image_to_video']),
  support('video', 'dmx.wan2.7.first-last-frame-to-video.v1', [
    'first_last_frame_video',
  ]),
  support('video', 'dmx.wan2.7.video-continuation.v1', ['video_extend']),
  support('video', 'dmx.wan2.7.storyboard-grid-to-video.v1', ['storyboard_grid_video']),
  support('video', 'dmx.wan2.7.multi-subject-reference-to-video.v1', [
    'multi_subject_reference_video',
  ]),
  support('video', 'dmx.kling-v2.6.text-to-video.v1', ['text_to_video']),
  support('video', 'dmx.kling-v2.6.first-frame-to-video.v1', ['image_to_video']),
  support('video', 'dmx.kling-v2.6.first-last-frame-to-video.v1', [
    'first_last_frame_video',
  ]),
  support('video', 'dmx.kling-v3.text-to-video.v1', ['text_to_video']),
  support('video', 'dmx.kling-v3.first-frame-to-video.v1', ['image_to_video']),
  support('video', 'dmx.kling-v3.first-last-frame-to-video.v1', [
    'first_last_frame_video',
  ]),
  support('video', 'dmx.kling-v3.subject-control-image-to-video.v1', [
    'subject_control_video',
  ]),
  support('video', 'dmx.kling-v3.multi-shot-image-to-video.v1', [
    'multi_shot_image_video',
  ]),
  support('video', 'dmx.vidu-q3.text-to-video.v1', ['text_to_video']),
  support('video', 'dmx.vidu-q3.image-to-video.v1', ['image_to_video']),
  support('video', 'dmx.vidu-q3.first-last-frame-to-video.v1', [
    'first_last_frame_video',
  ]),
  support('video', 'dmx.vidu-q2-pro.first-last-frame-to-video.v1', [
    'first_last_frame_video',
  ]),
  support('video', 'dmx.vidu-q2-ctv.reference-to-video.v1', ['reference_to_video']),
  support('video', 'dmx.minimax-hailuo-02.text-to-video.v1', ['text_to_video']),
  support('video', 'dmx.minimax-hailuo-02.first-frame-to-video.v1', ['image_to_video']),
  support('video', 'dmx.minimax-hailuo-02.first-last-frame-to-video.v1', [
    'first_last_frame_video',
  ]),
  support('video', 'dmx.minimax-hailuo-2.3.text-to-video.v1', ['text_to_video']),
  support('video', 'dmx.minimax-hailuo-2.3.first-frame-to-video.v1', ['image_to_video']),
  support('video', 'dmx.minimax-hailuo-2.3-fast.first-frame-to-video.v1', [
    'image_to_video',
  ]),
  support('video', 'dmx.seedance-1.5.text-to-video.v1', ['text_to_video']),
  support('video', 'dmx.seedance-1.5.first-frame-to-video.v1', ['image_to_video']),
  support('video', 'dmx.seedance-1.5.first-last-frame-to-video.v1', [
    'first_last_frame_video',
  ]),
  support('video', 'dmx.seedance-2.0.text-to-video.v1', ['text_to_video']),
  support('video', 'dmx.seedance-2.0-fast.text-to-video.v1', ['text_to_video']),
  support('video', 'dmx.seedance-2.0.first-frame-to-video.v1', ['image_to_video']),
  support('video', 'dmx.seedance-2.0-fast.first-frame-to-video.v1', ['image_to_video']),
  support('video', 'dmx.seedance-2.0.first-last-frame-to-video.v1', [
    'first_last_frame_video',
  ]),
  support('video', 'dmx.seedance-2.0-fast.first-last-frame-to-video.v1', [
    'first_last_frame_video',
  ]),
  support('video', 'dmx.seedance-2.0.reference-to-video.v1', ['reference_to_video']),
  support('video', 'dmx.seedance-2.0-fast.reference-to-video.v1', ['reference_to_video']),
  support('video', 'dmx.seedance-2.0.video-edit.v1', ['video_edit']),
  support('video', 'dmx.seedance-2.0-fast.video-edit.v1', ['video_edit']),
  support('video', 'dmx.seedance-2.0.video-extend.v1', ['video_extend']),
  support('video', 'dmx.seedance-2.0-fast.video-extend.v1', ['video_extend']),
  support('audio', 'dmx.music-2.0.generate.sync.v1', ['music_generation']),
  support('audio', 'dmx.music-2.0.generate.stream.v1', ['music_generation']),
  support('audio', 'dmx.music-2.5.generate.sync.v1', ['music_generation']),
  support('audio', 'dmx.music-2.5.generate.stream.v1', ['music_generation']),
  support('audio', 'dmx.music-2.6.generate.sync.v1', ['music_generation']),
  support('audio', 'dmx.lyrics.generate.v1', ['lyric_generation']),
];

export class ModelAdapterSupportRegistry implements ModelAdapterSupportRegistryLike {
  constructor(
    private readonly entries: readonly ModelAdapterSupportEntry[] = BUILTIN_ADAPTER_SUPPORT,
  ) {}

  find(model: ToolModelRecord): ModelAdapterSupportEntry | null {
    return (
      this.entries.find(
        (entry) =>
          entry.lane === model.category &&
          entry.operationProfileId === model.operation.profileId &&
          entry.functionTags.includes(model.operationTag),
      ) ?? null
    );
  }

  supports(model: ToolModelRecord) {
    return this.find(model) !== null;
  }
}

export const DEFAULT_MODEL_ADAPTER_SUPPORT_REGISTRY = new ModelAdapterSupportRegistry();

function support(
  lane: ModelCategory,
  operationProfileId: ModelOperationProfileId,
  functionTags: readonly ModelFunctionTag[],
): ModelAdapterSupportEntry {
  return {
    lane,
    operationProfileId,
    functionTags,
    verificationState: 'fixture_verified',
  };
}
