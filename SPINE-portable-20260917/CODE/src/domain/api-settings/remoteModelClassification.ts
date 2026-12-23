import type {
  ModelCapability,
  ModelCategory,
  ModelFunctionTag,
  ModelVerificationState,
  RemoteModelCandidate,
  ToolModelRecord,
} from './types';
import { modelOperationForFunctionTag } from './defaults';
import { findModelCapabilityProfile } from './modelCapabilityRegistry';

export function classifyRemoteModelName(remoteModelId: string): {
  category: ModelCategory;
  capabilities: ModelCapability[];
} {
  const name = remoteModelId.toLowerCase();
  const registryProfile = findModelCapabilityProfile(remoteModelId);
  if (registryProfile) {
    return {
      category: registryProfile.category,
      capabilities: registryProfile.capabilities,
    };
  }
  if (isVideoModelName(name)) {
    const functionTags = inferFunctionTagsForRemoteModel(remoteModelId, 'video');
    return {
      category: 'video',
      capabilities: capabilitiesFromFunctionTags(functionTags, 'video'),
    };
  }
  if (isAudioModelName(name)) {
    const functionTags = inferFunctionTagsForRemoteModel(remoteModelId, 'audio');
    return {
      category: 'audio',
      capabilities: capabilitiesFromFunctionTags(functionTags, 'audio'),
    };
  }
  if (isImageModelName(name)) {
    const functionTags = inferFunctionTagsForRemoteModel(remoteModelId, 'image');
    return {
      category: 'image',
      capabilities: capabilitiesFromFunctionTags(functionTags, 'image'),
    };
  }
  return {
    category: 'reasoning_multimodal',
    capabilities: ['text_reasoning', 'prompt_optimize', 'structured_json'],
  };
}

export function inferFunctionTagsForRemoteModel(
  remoteModelId: string,
  category?: ModelCategory,
): ModelFunctionTag[] {
  const name = remoteModelId.toLowerCase().trim();
  const inferredCategory = category ?? inferCategoryFromName(name);

  if (inferredCategory === 'video') {
    const registryProfile = findModelCapabilityProfile(remoteModelId);
    if (registryProfile?.category === 'video') return registryProfile.functionTags;
    if (name.includes('i2v')) return ['image_to_video'];
    if (name.includes('first') && name.includes('last')) return ['first_last_frame_video'];
    return ['text_to_video', 'image_to_video'];
  }

  if (inferredCategory === 'reasoning_multimodal') {
    return ['reasoning'];
  }

  if (inferredCategory === 'audio') {
    const registryProfile = findModelCapabilityProfile(remoteModelId);
    return registryProfile?.category === 'audio' ? registryProfile.functionTags : [];
  }

  const registryProfile = findModelCapabilityProfile(remoteModelId);
  if (registryProfile && registryProfile.category === inferredCategory) {
    return registryProfile.functionTags;
  }

  return [];
}

export function mergeRemoteModelCandidates(
  current: RemoteModelCandidate[],
  providerId: string,
  remoteModelIds: string[],
  now = new Date(),
): RemoteModelCandidate[] {
  const byIdentity = new Map(
    current.map((candidate) => [`${candidate.providerId}:${candidate.remoteModelId}`, candidate]),
  );
  const usedIds = new Map(
    current.map((candidate) => [candidate.id, `${candidate.providerId}:${candidate.remoteModelId}`]),
  );

  for (const remoteModelId of uniqueTrimmed(remoteModelIds)) {
    const identity = `${providerId}:${remoteModelId}`;
    const existing = byIdentity.get(identity);
    const classified = classifyRemoteModelName(remoteModelId);
    const baseId = `candidate.${providerId}.${identitySegment(remoteModelId)}`;
    let candidateId = existing?.id ?? baseId;
    if (!existing && usedIds.has(candidateId) && usedIds.get(candidateId) !== identity) {
      candidateId = `${baseId}.${identityHash(remoteModelId)}`;
      let suffix = 2;
      while (usedIds.has(candidateId) && usedIds.get(candidateId) !== identity) {
        candidateId = `${baseId}.${identityHash(remoteModelId)}-${suffix++}`;
      }
    }
    byIdentity.set(identity, {
      id: candidateId,
      providerId,
      remoteModelId,
      displayName: existing?.displayName ?? remoteModelId,
      status: existing?.status ?? 'pending',
      availableForBinding: existing?.availableForBinding ?? true,
      suggestedCategory: classified.category,
      suggestedCapabilities: classified.capabilities,
      firstSeenAt: existing?.firstSeenAt ?? now.toISOString(),
      lastSeenAt: now.toISOString(),
    });
    usedIds.set(candidateId, identity);
  }

  return Array.from(byIdentity.values());
}

export function createModelFromCandidate(
  candidate: RemoteModelCandidate,
  category: ModelCategory = candidate.suggestedCategory,
  functionTag: ModelFunctionTag = defaultFunctionTag(category),
  now = new Date(),
): ToolModelRecord {
  const exactProfile = findModelCapabilityProfile(candidate.remoteModelId);
  const usesExactSnapshot =
    category === 'image' ||
    category === 'audio' ||
    (category === 'video' && exactProfile?.category === 'video');
  const functionTags = usesExactSnapshot
    ? exactProfile?.category === category
      ? exactProfile.functionTags
      : []
    : mergeFunctionTags(
        [functionTag],
        inferFunctionTagsForRemoteModel(candidate.remoteModelId, category),
        category,
      );
  const capabilities = usesExactSnapshot
    ? exactProfile?.category === category
      ? exactProfile.capabilities
      : []
    : capabilitiesForCategory(category, [
        ...candidate.suggestedCapabilities,
        ...capabilitiesFromFunctionTags(functionTags, category),
      ]);
  return {
    id: `model.${category}.${functionTag}.${candidate.providerId}.${identitySegment(candidate.remoteModelId)}`,
    providerId: candidate.providerId,
    remoteModelId: candidate.remoteModelId,
    displayName: candidate.displayName,
    modelName: candidate.displayName,
    featureNote: '',
    category,
    capabilities,
    functionTags,
    operationTag: functionTag,
    description: '',
    enabled: false,
    activeForTools: false,
    requiresProtocolReview: false,
    operation: modelOperationForFunctionTag(functionTag),
    createdAt: now.toISOString(),
  };
}

function inferCategoryFromName(name: string): ModelCategory {
  if (isVideoModelName(name)) return 'video';
  if (isAudioModelName(name)) return 'audio';
  if (isImageModelName(name)) return 'image';
  return 'reasoning_multimodal';
}

function mergeFunctionTags(
  primary: ModelFunctionTag[],
  inferred: ModelFunctionTag[],
  category: ModelCategory,
): ModelFunctionTag[] {
  const allowed = new Set(functionTagsForCategory(category));
  return Array.from(new Set([...primary, ...inferred])).filter((tag) => allowed.has(tag));
}

function functionTagsForCategory(category: ModelCategory): ModelFunctionTag[] {
  if (category === 'image')
    return ['text_to_image', 'image_edit', 'image_fusion', 'image_variation'];
  if (category === 'video')
    return [
      'text_to_video',
      'image_to_video',
      'first_last_frame_video',
      'subject_control_video',
      'multi_shot_image_video',
      'reference_to_video',
      'video_edit',
      'video_extend',
      'storyboard_grid_video',
      'multi_subject_reference_video',
    ];
  if (category === 'audio') return ['music_generation', 'lyric_generation'];
  return ['reasoning'];
}

function capabilitiesFromFunctionTags(
  functionTags: ModelFunctionTag[],
  category: ModelCategory,
): ModelCapability[] {
  if (category === 'image') {
    const capabilities: ModelCapability[] = [];
    for (const tag of functionTags) {
      if (tag === 'text_to_image') capabilities.push('text_to_image', 'transparent');
      if (tag === 'image_edit') capabilities.push('image_edit');
      if (tag === 'image_fusion') capabilities.push('multi_image', 'image_to_image');
      if (tag === 'image_variation') capabilities.push('image_to_image');
    }
    return Array.from(new Set(capabilities));
  }
  if (category === 'video') {
    const capabilities: ModelCapability[] = [];
    for (const tag of functionTags) {
      if (tag === 'text_to_video') capabilities.push('text_to_video');
      if (tag === 'image_to_video') capabilities.push('image_to_video');
      if (tag === 'first_last_frame_video')
        capabilities.push('first_last_frame_video', 'image_to_video');
      if (tag === 'subject_control_video')
        capabilities.push('subject_control_video', 'image_to_video');
      if (tag === 'multi_shot_image_video')
        capabilities.push('multi_shot_image_video', 'image_to_video');
      if (tag === 'reference_to_video') capabilities.push('reference_to_video');
      if (tag === 'video_edit') capabilities.push('video_edit');
      if (tag === 'video_extend') capabilities.push('video_extend');
      if (tag === 'storyboard_grid_video') capabilities.push('storyboard_grid_video');
      if (tag === 'multi_subject_reference_video') {
        capabilities.push('multi_subject_reference_video');
      }
    }
    return Array.from(new Set(capabilities.length ? capabilities : ['text_to_video']));
  }
  if (category === 'audio') {
    const capabilities: ModelCapability[] = [];
    for (const tag of functionTags) {
      if (tag === 'music_generation') capabilities.push('music_generation', 'instrumental_music');
      if (tag === 'lyric_generation') capabilities.push('lyric_generation');
    }
    return Array.from(new Set(capabilities));
  }
  return ['text_reasoning', 'prompt_optimize', 'structured_json'];
}

export function canActivateModel(
  model: ToolModelRecord,
  providerEnabled: boolean,
  hasSecret: boolean,
  adapterSupported: boolean,
  verificationState: ModelVerificationState,
  providerManualReviewRequired = false,
) {
  return Boolean(
    providerEnabled &&
    !providerManualReviewRequired &&
    hasSecret &&
    adapterSupported &&
    ['fixture_verified', 'live_safe_verified', 'live_verified'].includes(verificationState) &&
    !model.requiresProtocolReview &&
    model.remoteModelId.trim() &&
    model.capabilities.length > 0 &&
    model.operation.path.trim() &&
    operationMatchesCategory(model),
  );
}

function operationMatchesCategory(model: ToolModelRecord) {
  if (model.category === 'reasoning_multimodal') {
    return [
      'openai_chat_message',
      'openai_response_output_text',
      'gemini_text_parts',
      'anthropic_content_blocks',
    ].includes(model.operation.responseType);
  }
  if (model.category === 'image') {
    return [
      'image_url_or_b64',
      'response_output_image',
      'qwen_legacy_image_results',
      'chat_output_image',
      'gemini_image_parts',
    ].includes(model.operation.responseType);
  }
  if (model.category === 'audio') {
    return ['dmx_music_audio', 'dmx_music_audio_sse', 'dmx_lyrics_text'].includes(
      model.operation.responseType,
    );
  }
  if (model.category === 'video') {
    const query = model.operation.task?.query;
    const download = model.operation.task?.download;
    if (
      model.operation.profileId === 'dmx.wan2.7.text-to-video.v1' ||
      model.operation.profileId === 'dmx.wan2.7.first-frame-to-video.v1' ||
      model.operation.profileId === 'dmx.wan2.7.first-last-frame-to-video.v1' ||
      model.operation.profileId === 'dmx.wan2.7.video-continuation.v1' ||
      model.operation.profileId === 'dmx.wan2.7.storyboard-grid-to-video.v1' ||
      model.operation.profileId === 'dmx.wan2.7.multi-subject-reference-to-video.v1'
    ) {
      const isText = model.operation.profileId === 'dmx.wan2.7.text-to-video.v1';
      const isStoryboard = model.operation.profileId === 'dmx.wan2.7.storyboard-grid-to-video.v1';
      const isR2v =
        isStoryboard ||
        model.operation.profileId === 'dmx.wan2.7.multi-subject-reference-to-video.v1';
      const expectedRequestBodyType =
        model.operation.profileId === 'dmx.wan2.7.text-to-video.v1'
          ? 'dmx_wan_2_7_text_submit_json'
          : model.operation.profileId === 'dmx.wan2.7.first-frame-to-video.v1'
            ? 'dmx_wan_2_7_first_frame_submit_json'
            : model.operation.profileId === 'dmx.wan2.7.first-last-frame-to-video.v1'
              ? 'dmx_wan_2_7_first_last_frame_submit_json'
              : model.operation.profileId === 'dmx.wan2.7.video-continuation.v1'
                ? 'dmx_wan_2_7_video_continuation_submit_json'
                : isStoryboard
                  ? 'dmx_wan_2_7_storyboard_grid_submit_json'
                  : 'dmx_wan_2_7_multi_subject_reference_submit_json';
      return Boolean(
        model.remoteModelId ===
          (isText
            ? 'wan2.7-t2v-2026-06-12'
            : isR2v
              ? 'wan2.7-r2v-2026-06-12'
              : 'wan2.7-i2v-2026-04-25') &&
        model.operation.requestBodyType === expectedRequestBodyType &&
        model.operation.responseType === 'dmx_wan_2_7_responses_task' &&
        query?.requestBodyType === 'dmx_wan_2_7_query_json' &&
        query.responseType === 'dmx_wan_2_7_responses_result' &&
        !download,
      );
    }
    if (
      model.operation.profileId === 'dmx.wan2.6.text-to-video.v1' ||
      model.operation.profileId === 'dmx.wan2.6.first-frame-to-video.v1'
    ) {
      const isText = model.operation.profileId === 'dmx.wan2.6.text-to-video.v1';
      return Boolean(
        model.remoteModelId === (isText ? 'wan2.6-t2v' : 'wan2.6-i2v') &&
        model.operation.requestBodyType ===
          (isText ? 'dmx_wan_2_6_text_submit_json' : 'dmx_wan_2_6_first_frame_submit_json') &&
        model.operation.responseType === 'dmx_wan_2_6_responses_task' &&
        query?.requestBodyType === 'dmx_wan_2_6_query_json' &&
        query.responseType === 'dmx_wan_2_6_responses_result' &&
        !download,
      );
    }
    if (
      model.operation.profileId === 'dmx.kling-v2.6.text-to-video.v1' ||
      model.operation.profileId === 'dmx.kling-v2.6.first-frame-to-video.v1' ||
      model.operation.profileId === 'dmx.kling-v2.6.first-last-frame-to-video.v1'
    ) {
      const isText = model.operation.profileId === 'dmx.kling-v2.6.text-to-video.v1';
      const expectedModelId = isText ? 'kling-v2-6-text2video' : 'kling-v2-6-image2video';
      const expectedRequestBodyType = isText
        ? 'dmx_kling_v2_6_text_submit_json'
        : model.operation.profileId === 'dmx.kling-v2.6.first-frame-to-video.v1'
          ? 'dmx_kling_v2_6_first_frame_submit_json'
          : 'dmx_kling_v2_6_first_last_frame_submit_json';
      return Boolean(
        model.remoteModelId === expectedModelId &&
        model.operation.requestBodyType === expectedRequestBodyType &&
        model.operation.responseType === 'dmx_kling_v2_6_task' &&
        query?.requestBodyType ===
          (isText ? 'dmx_kling_v2_6_text_query_json' : 'dmx_kling_v2_6_image_query_json') &&
        query.responseType === (isText ? 'dmx_kling_v2_6_text_sse' : 'dmx_kling_v2_6_image_sse') &&
        !download,
      );
    }
    if (
      model.operation.profileId === 'dmx.kling-v3.text-to-video.v1' ||
      model.operation.profileId === 'dmx.kling-v3.first-frame-to-video.v1' ||
      model.operation.profileId === 'dmx.kling-v3.first-last-frame-to-video.v1' ||
      model.operation.profileId === 'dmx.kling-v3.subject-control-image-to-video.v1' ||
      model.operation.profileId === 'dmx.kling-v3.multi-shot-image-to-video.v1'
    ) {
      const expectedRequestBodyType =
        model.operation.profileId === 'dmx.kling-v3.text-to-video.v1'
          ? 'dmx_kling_v3_text_submit_json'
          : model.operation.profileId === 'dmx.kling-v3.first-frame-to-video.v1'
            ? 'dmx_kling_v3_first_frame_submit_json'
            : model.operation.profileId === 'dmx.kling-v3.first-last-frame-to-video.v1'
              ? 'dmx_kling_v3_first_last_frame_submit_json'
              : model.operation.profileId === 'dmx.kling-v3.subject-control-image-to-video.v1'
                ? 'dmx_kling_v3_subject_control_submit_json'
                : 'dmx_kling_v3_multi_shot_image_submit_json';
      return Boolean(
        model.remoteModelId.trim() === 'kling-v3' &&
        model.operation.requestBodyType === expectedRequestBodyType &&
        model.operation.responseType === 'dmx_kling_v3_responses_task' &&
        query?.requestBodyType === 'dmx_kling_v3_query_json' &&
        query.responseType === 'dmx_kling_v3_responses_result' &&
        !download,
      );
    }
    if (model.operation.profileId === 'dmx.vidu-q3.text-to-video.v1') {
      return Boolean(
        model.operation.requestBodyType === 'dmx_vidu_q3_submit_json' &&
        model.operation.responseType === 'dmx_vidu_q3_task' &&
        query?.requestBodyType === 'dmx_vidu_q3_query_json' &&
        query.responseType === 'dmx_vidu_q3_sse',
      );
    }
    if (model.operation.profileId === 'dmx.vidu-q3.image-to-video.v1') {
      return Boolean(
        model.operation.requestBodyType === 'dmx_vidu_q3_image_submit_json' &&
        model.operation.responseType === 'dmx_vidu_q3_task' &&
        query?.requestBodyType === 'dmx_vidu_q3_query_json' &&
        query.responseType === 'dmx_vidu_q3_sse',
      );
    }
    if (model.operation.profileId === 'dmx.vidu-q3.first-last-frame-to-video.v1') {
      return Boolean(
        model.operation.requestBodyType === 'dmx_vidu_q3_first_last_frame_submit_json' &&
        model.operation.responseType === 'dmx_vidu_q3_task' &&
        query?.requestBodyType === 'dmx_vidu_q3_query_json' &&
        query.responseType === 'dmx_vidu_q3_sse',
      );
    }
    if (
      model.operation.profileId === 'dmx.vidu-q2-pro.first-last-frame-to-video.v1' ||
      model.operation.profileId === 'dmx.vidu-q2-ctv.reference-to-video.v1'
    ) {
      const expectedRequestBodyType =
        model.operation.profileId === 'dmx.vidu-q2-pro.first-last-frame-to-video.v1'
          ? 'dmx_vidu_q2_pro_first_last_frame_submit_json'
          : 'dmx_vidu_q2_ctv_reference_submit_json';
      return Boolean(
        model.operation.requestBodyType === expectedRequestBodyType &&
        model.operation.responseType === 'dmx_vidu_q2_task' &&
        query?.requestBodyType === 'dmx_vidu_q2_query_json' &&
        query.responseType === 'dmx_vidu_q2_sse',
      );
    }
    if (
      model.operation.profileId === 'dmx.minimax-hailuo-02.text-to-video.v1' ||
      model.operation.profileId === 'dmx.minimax-hailuo-02.first-frame-to-video.v1' ||
      model.operation.profileId === 'dmx.minimax-hailuo-02.first-last-frame-to-video.v1'
    ) {
      const expectedRequestBodyType =
        model.operation.profileId === 'dmx.minimax-hailuo-02.text-to-video.v1'
          ? 'dmx_minimax_hailuo_02_text_submit_json'
          : model.operation.profileId === 'dmx.minimax-hailuo-02.first-frame-to-video.v1'
            ? 'dmx_minimax_hailuo_02_first_frame_submit_json'
            : 'dmx_minimax_hailuo_02_first_last_frame_submit_json';
      return Boolean(
        model.remoteModelId === 'MiniMax-Hailuo-02' &&
        model.operation.requestBodyType === expectedRequestBodyType &&
        model.operation.responseType === 'dmx_minimax_hailuo_task' &&
        query?.requestBodyType === 'dmx_minimax_hailuo_query_json' &&
        query.responseType === 'dmx_minimax_hailuo_query_result' &&
        download?.requestBodyType === 'dmx_minimax_hailuo_get_json' &&
        download.responseType === 'dmx_minimax_hailuo_file_result',
      );
    }
    if (
      model.operation.profileId === 'dmx.minimax-hailuo-2.3.text-to-video.v1' ||
      model.operation.profileId === 'dmx.minimax-hailuo-2.3.first-frame-to-video.v1' ||
      model.operation.profileId === 'dmx.minimax-hailuo-2.3-fast.first-frame-to-video.v1'
    ) {
      const expected =
        model.operation.profileId === 'dmx.minimax-hailuo-2.3.text-to-video.v1'
          ? {
              modelId: 'MiniMax-Hailuo-2.3',
              requestBodyType: 'dmx_minimax_hailuo_2_3_text_submit_json',
            }
          : model.operation.profileId === 'dmx.minimax-hailuo-2.3.first-frame-to-video.v1'
            ? {
                modelId: 'MiniMax-Hailuo-2.3',
                requestBodyType: 'dmx_minimax_hailuo_2_3_first_frame_submit_json',
              }
            : {
                modelId: 'MiniMax-Hailuo-2.3-Fast',
                requestBodyType: 'dmx_minimax_hailuo_2_3_fast_first_frame_submit_json',
              };
      return Boolean(
        model.remoteModelId === expected.modelId &&
        model.operation.requestBodyType === expected.requestBodyType &&
        model.operation.responseType === 'dmx_minimax_hailuo_task' &&
        query?.requestBodyType === 'dmx_minimax_hailuo_query_json' &&
        query.responseType === 'dmx_minimax_hailuo_query_result' &&
        download?.requestBodyType === 'dmx_minimax_hailuo_get_json' &&
        download.responseType === 'dmx_minimax_hailuo_file_result',
      );
    }
    if (
      model.operation.profileId === 'dmx.seedance-1.5.text-to-video.v1' ||
      model.operation.profileId === 'dmx.seedance-1.5.first-frame-to-video.v1' ||
      model.operation.profileId === 'dmx.seedance-1.5.first-last-frame-to-video.v1'
    ) {
      const expectedRequestBodyType =
        model.operation.profileId === 'dmx.seedance-1.5.first-last-frame-to-video.v1'
          ? 'dmx_seedance_1_5_first_last_frame_submit_json'
          : model.operation.profileId === 'dmx.seedance-1.5.first-frame-to-video.v1'
            ? 'dmx_seedance_1_5_first_frame_submit_json'
            : 'dmx_seedance_1_5_submit_json';
      return Boolean(
        model.operation.requestBodyType === expectedRequestBodyType &&
        model.operation.responseType === 'dmx_seedance_1_5_task' &&
        query?.requestBodyType === 'dmx_seedance_1_5_query_json' &&
        query.responseType === 'dmx_seedance_1_5_sse',
      );
    }
    if (
      model.operation.profileId === 'dmx.seedance-2.0.text-to-video.v1' ||
      model.operation.profileId === 'dmx.seedance-2.0-fast.text-to-video.v1'
    ) {
      return Boolean(
        model.operation.requestBodyType === 'dmx_seedance_2_0_submit_json' &&
        model.operation.responseType === 'dmx_seedance_2_0_task' &&
        query?.requestBodyType === 'dmx_seedance_2_0_query_json' &&
        query.responseType === 'dmx_seedance_2_0_result',
      );
    }
    if (
      model.operation.profileId === 'dmx.seedance-2.0.first-frame-to-video.v1' ||
      model.operation.profileId === 'dmx.seedance-2.0-fast.first-frame-to-video.v1'
    ) {
      return Boolean(
        model.operation.requestBodyType === 'dmx_seedance_2_0_first_frame_submit_json' &&
        model.operation.responseType === 'dmx_seedance_2_0_task' &&
        query?.requestBodyType === 'dmx_seedance_2_0_query_json' &&
        query.responseType === 'dmx_seedance_2_0_result',
      );
    }
    if (
      model.operation.profileId === 'dmx.seedance-2.0.first-last-frame-to-video.v1' ||
      model.operation.profileId === 'dmx.seedance-2.0-fast.first-last-frame-to-video.v1'
    ) {
      return Boolean(
        model.operation.requestBodyType === 'dmx_seedance_2_0_first_last_frame_submit_json' &&
        model.operation.responseType === 'dmx_seedance_2_0_task' &&
        query?.requestBodyType === 'dmx_seedance_2_0_query_json' &&
        query.responseType === 'dmx_seedance_2_0_result',
      );
    }
    if (
      model.operation.profileId === 'dmx.seedance-2.0.reference-to-video.v1' ||
      model.operation.profileId === 'dmx.seedance-2.0-fast.reference-to-video.v1'
    ) {
      return Boolean(
        model.operation.requestBodyType === 'dmx_seedance_2_0_reference_submit_json' &&
        model.operation.responseType === 'dmx_seedance_2_0_task' &&
        query?.requestBodyType === 'dmx_seedance_2_0_query_json' &&
        query.responseType === 'dmx_seedance_2_0_result',
      );
    }
    if (
      model.operation.profileId === 'dmx.seedance-2.0.video-edit.v1' ||
      model.operation.profileId === 'dmx.seedance-2.0-fast.video-edit.v1'
    ) {
      return Boolean(
        model.operation.requestBodyType === 'dmx_seedance_2_0_video_edit_submit_json' &&
        model.operation.responseType === 'dmx_seedance_2_0_task' &&
        query?.requestBodyType === 'dmx_seedance_2_0_query_json' &&
        query.responseType === 'dmx_seedance_2_0_result',
      );
    }
    if (
      model.operation.profileId === 'dmx.seedance-2.0.video-extend.v1' ||
      model.operation.profileId === 'dmx.seedance-2.0-fast.video-extend.v1'
    ) {
      return Boolean(
        model.operation.requestBodyType === 'dmx_seedance_2_0_video_extend_submit_json' &&
        model.operation.responseType === 'dmx_seedance_2_0_task' &&
        query?.requestBodyType === 'dmx_seedance_2_0_query_json' &&
        query.responseType === 'dmx_seedance_2_0_result',
      );
    }
    return false;
  }
  return false;
}

function capabilitiesForCategory(
  category: ModelCategory,
  suggested: ModelCapability[],
): ModelCapability[] {
  if (category === 'image') {
    const next = suggested.filter((capability) =>
      ['text_to_image', 'image_to_image', 'image_edit', 'multi_image', 'transparent'].includes(
        capability,
      ),
    );
    return next.length ? next : ['text_to_image'];
  }
  if (category === 'video') {
    const next = suggested.filter((capability) =>
      [
        'text_to_video',
        'image_to_video',
        'first_frame_video',
        'first_last_frame_video',
        'subject_control_video',
        'multi_shot_image_video',
        'reference_to_video',
        'video_edit',
        'video_extend',
        'storyboard_grid_video',
        'multi_subject_reference_video',
      ].includes(capability),
    );
    return next.length ? next : ['text_to_video'];
  }
  if (category === 'audio') {
    const next = suggested.filter((capability) =>
      ['music_generation', 'lyric_generation', 'instrumental_music'].includes(capability),
    );
    return next.length ? next : ['music_generation'];
  }
  const next = suggested.filter((capability) =>
    [
      'text_reasoning',
      'vision_reasoning',
      'structured_json',
      'prompt_optimize',
      'quality_check',
    ].includes(capability),
  );
  return next.length ? next : ['text_reasoning'];
}

function defaultFunctionTag(category: ModelCategory): ModelFunctionTag {
  if (category === 'image') return 'text_to_image';
  if (category === 'video') return 'text_to_video';
  if (category === 'audio') return 'music_generation';
  return 'reasoning';
}

function isImageModelName(name: string) {
  return (
    name.includes('gpt-image') ||
    name.includes('image') ||
    name.includes('imagen') ||
    name.includes('seedream') ||
    name.includes('qwen-image') ||
    name.includes('flux-kontext') ||
    name.includes('kontext') ||
    name.includes('nano-banana') ||
    name.includes('recraft')
  );
}

function isVideoModelName(name: string) {
  return (
    name.includes('video') ||
    name.includes('seedance') ||
    name.includes('kling') ||
    name.includes('hailuo') ||
    name.includes('vidu') ||
    name.includes('veo') ||
    name.includes('pixverse') ||
    name.includes('i2v') ||
    name.includes('t2v')
  );
}

function isAudioModelName(name: string) {
  return (
    name.includes('music-2.') ||
    name.includes('text-to-music') ||
    name.includes('music-generation') ||
    name.includes('lyric_generation') ||
    name.includes('lyrics-generation')
  );
}

function uniqueTrimmed(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
}

function identitySegment(value: string) {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') ||
    encodeURIComponent(value.trim()).replace(/%/g, '_') ||
    'model'
  );
}

function identityHash(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
