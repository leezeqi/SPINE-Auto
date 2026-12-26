export type ModelCategory = 'reasoning_multimodal' | 'image' | 'video' | 'audio';

export type ProviderProfileId = 'dmxapi' | 'openai-compatible' | 'gemini' | 'custom';

export type ReasoningOperationProfileId =
  | 'openai.chat-completions.v1'
  | 'openai.responses.v1'
  | 'gemini.generate-content.v1beta'
  | 'anthropic.messages.v1';

export type VideoOperationProfileId =
  | 'dmx.wan2.7.text-to-video.v1'
  | 'dmx.wan2.7.first-frame-to-video.v1'
  | 'dmx.wan2.7.first-last-frame-to-video.v1'
  | 'dmx.wan2.7.video-continuation.v1'
  | 'dmx.wan2.7.storyboard-grid-to-video.v1'
  | 'dmx.wan2.7.multi-subject-reference-to-video.v1'
  | 'dmx.wan2.6.text-to-video.v1'
  | 'dmx.wan2.6.first-frame-to-video.v1'
  | 'dmx.kling-v2.6.text-to-video.v1'
  | 'dmx.kling-v2.6.first-frame-to-video.v1'
  | 'dmx.kling-v2.6.first-last-frame-to-video.v1'
  | 'dmx.kling-v3.text-to-video.v1'
  | 'dmx.kling-v3.first-frame-to-video.v1'
  | 'dmx.kling-v3.first-last-frame-to-video.v1'
  | 'dmx.kling-v3.subject-control-image-to-video.v1'
  | 'dmx.kling-v3.multi-shot-image-to-video.v1'
  | 'dmx.vidu-q3.text-to-video.v1'
  | 'dmx.vidu-q3.image-to-video.v1'
  | 'dmx.vidu-q3.first-last-frame-to-video.v1'
  | 'dmx.vidu-q2-pro.first-last-frame-to-video.v1'
  | 'dmx.vidu-q2-ctv.reference-to-video.v1'
  | 'dmx.minimax-hailuo-02.text-to-video.v1'
  | 'dmx.minimax-hailuo-02.first-frame-to-video.v1'
  | 'dmx.minimax-hailuo-02.first-last-frame-to-video.v1'
  | 'dmx.minimax-hailuo-2.3.text-to-video.v1'
  | 'dmx.minimax-hailuo-2.3.first-frame-to-video.v1'
  | 'dmx.minimax-hailuo-2.3-fast.first-frame-to-video.v1'
  | 'dmx.seedance-1.5.text-to-video.v1'
  | 'dmx.seedance-1.5.first-frame-to-video.v1'
  | 'dmx.seedance-1.5.first-last-frame-to-video.v1'
  | 'dmx.seedance-2.0.text-to-video.v1'
  | 'dmx.seedance-2.0-fast.text-to-video.v1'
  | 'dmx.seedance-2.0.first-frame-to-video.v1'
  | 'dmx.seedance-2.0-fast.first-frame-to-video.v1'
  | 'dmx.seedance-2.0.first-last-frame-to-video.v1'
  | 'dmx.seedance-2.0-fast.first-last-frame-to-video.v1'
  | 'dmx.seedance-2.0.reference-to-video.v1'
  | 'dmx.seedance-2.0-fast.reference-to-video.v1'
  | 'dmx.seedance-2.0.video-edit.v1'
  | 'dmx.seedance-2.0-fast.video-edit.v1'
  | 'dmx.seedance-2.0.video-extend.v1'
  | 'dmx.seedance-2.0-fast.video-extend.v1';

export type ImageOperationProfileId =
  | 'openai.images.generate.v1'
  | 'openai.images.edit.v1'
  | 'dmx.responses-image.v1'
  | 'dmx.seedream.images-generate.v1'
  | 'dmx.seedream.responses-image.v1'
  | 'dmx.wan.responses-image.v1'
  | 'dmx.qwen.images-generate.v1'
  | 'dmx.qwen.images-edit.v1'
  | 'dmx.qwen.responses-image.v1'
  | 'dmx.z-image.responses-image.v1'
  | 'gemini.generate-content-image.v1beta'
  | 'dmx.chat-image.v1'
  | 'dmx.mai.images-generate.v1'
  | 'dmx.mai.images-edit.v1'
  | 'dmx.ark.images-generate.v3'
  | 'dmx.images-json.generate.v1'
  | 'dmx.images-json.edit.v1'
  | 'dmx.images-json.reference.v1';

export type AudioOperationProfileId =
  | 'dmx.music-2.0.generate.sync.v1'
  | 'dmx.music-2.0.generate.stream.v1'
  | 'dmx.music-2.5.generate.sync.v1'
  | 'dmx.music-2.5.generate.stream.v1'
  | 'dmx.music-2.6.generate.sync.v1'
  | 'dmx.lyrics.generate.v1';

export type ModelOperationProfileId =
  | ReasoningOperationProfileId
  | VideoOperationProfileId
  | ImageOperationProfileId
  | AudioOperationProfileId
  | 'dmx.music.generate.v1'
  | 'dmx.video.generate.v1';

export type ModelExecutionMode = 'sync' | 'stream' | 'async_job';

export type ModelVerificationState =
  | 'documented'
  | 'indexed'
  | 'fixture_verified'
  | 'live_safe_verified'
  | 'live_verified'
  | 'stale'
  | 'blocked';

export type ModelInvocationAuthStrategy =
  | 'bearer'
  | 'raw-authorization'
  | 'authorization-token'
  | 'x-goog-api-key'
  | 'x-api-key'
  | 'query-key';

export type ModelCapability =
  | 'text_reasoning'
  | 'vision_reasoning'
  | 'structured_json'
  | 'prompt_optimize'
  | 'quality_check'
  | 'text_to_image'
  | 'image_to_image'
  | 'image_edit'
  | 'multi_image'
  | 'transparent'
  | 'text_to_video'
  | 'image_to_video'
  | 'first_frame_video'
  | 'first_last_frame_video'
  | 'subject_control_video'
  | 'multi_shot_image_video'
  | 'reference_to_video'
  | 'video_edit'
  | 'video_extend'
  | 'storyboard_grid_video'
  | 'multi_subject_reference_video'
  | 'music_generation'
  | 'lyric_generation'
  | 'instrumental_music';

export type ModelFunctionTag =
  | 'text_to_image'
  | 'image_edit'
  | 'image_fusion'
  | 'image_variation'
  | 'text_to_video'
  | 'image_to_video'
  | 'first_last_frame_video'
  | 'subject_control_video'
  | 'multi_shot_image_video'
  | 'reference_to_video'
  | 'video_edit'
  | 'video_extend'
  | 'storyboard_grid_video'
  | 'multi_subject_reference_video'
  | 'music_generation'
  | 'lyric_generation'
  | 'reasoning';

export type ModelListAuthStrategy =
  | 'bearer'
  | 'raw-authorization'
  | 'x-goog-api-key'
  | 'custom-headers'
  | 'none';

/** Stable identifiers for the small set of model-list protocols supported by the SPA. */
export type ModelListContractId =
  | 'dmx-model-list-v1'
  | 'openai-model-list-v1'
  | 'gemini-model-list-v1'
  | 'custom-model-list-v1';

export type ProviderTransportPolicy = 'https-only' | 'allow-local-http';

export type ProviderSecretPresence = 'unknown' | 'missing' | 'stored' | 'error';

export type ProviderConnectionState =
  | 'idle'
  | 'running'
  | 'passed'
  | 'failed'
  | 'cancelled'
  | 'stale';

export type ProviderModelIndexState =
  | 'never'
  | 'syncing'
  | 'ready'
  | 'stale'
  | 'failed'
  | 'cancelled';

export type ModelConnectionState = 'idle' | 'running' | 'passed' | 'failed' | 'cancelled' | 'stale';

export type ProviderRequestErrorCode =
  | 'INVALID_BASE_URL'
  | 'UNSAFE_TARGET'
  | 'REQUEST_TOO_LARGE'
  | 'AUTH_FAILED'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'HTTP_ERROR'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'BROWSER_NETWORK_BLOCKED'
  | 'WORKSPACE_SESSION_UNAVAILABLE'
  | 'RESPONSE_TOO_LARGE'
  | 'RESPONSE_STREAM_UNAVAILABLE'
  | 'INVALID_JSON'
  | 'INVALID_RESPONSE_SHAPE'
  | 'STORAGE_DENIED'
  | 'CONCURRENT_MODIFICATION';

export interface ProviderRequestError {
  code: ProviderRequestErrorCode;
  message: string;
  providerId: string;
  configRevision: number;
  status?: number;
  origin?: string;
  path?: string;
  occurredAt: string;
}

export type ProviderHeaderValueSource = 'api-key' | 'bearer-api-key' | 'user-input' | 'static';

export interface ProviderHeaderTemplate {
  name: string;
  valueSource: ProviderHeaderValueSource;
  value?: string;
}

export interface ModelListContract {
  /** New persisted identity; optional for backwards-compatible callers. */
  contractId?: ModelListContractId;
  method: 'GET' | 'POST';
  path: string;
  modelsUrl?: string;
  authStrategy: ModelListAuthStrategy;
  headers: ProviderHeaderTemplate[];
  responseShape: 'openai-model-list' | 'array' | 'custom';
  transportPolicy?: ProviderTransportPolicy;
}

export interface ProviderCardState {
  id: string;
  profileId: ProviderProfileId;
  name: string;
  baseUrl: string;
  enabled: boolean;
  isDefault: boolean;
  /** Runtime projection only; never written to the v2 persisted DTO. */
  apiKeyStored: boolean;
  /** Runtime projection generated from ProviderSecretVault. */
  secretPresence?: ProviderSecretPresence;
  /** Independent runtime state; legacy probeStatus remains for compatibility. */
  connectionState?: ProviderConnectionState;
  /** Independent runtime/index projection; legacy modelIndexStatus remains for compatibility. */
  modelIndexState?: ProviderModelIndexState;
  /** Incremented when URL/profile/contract/transport or Key changes. */
  configRevision?: number;
  lastRequestError?: ProviderRequestError;
  /** Controlled non-secret metadata used by the DMX model-list contract. */
  modelListAccountId?: string;
  /** Legacy/custom contract could not be proven to match a built-in allowlist. */
  manualReviewRequired?: boolean;
  modelListContract: ModelListContract;
  modelIndexStatus: 'idle' | 'loading' | 'ready' | 'failed';
  modelIndexUpdatedAt?: string;
  remoteModelCount: number;
  pendingModelCount: number;
  probeStatus: 'idle' | 'pass' | 'fail';
  probeMessage?: string;
}

export type ModelRequestBodyType =
  | 'openai_chat_completions_json'
  | 'openai_responses_reasoning_json'
  | 'gemini_reasoning_json'
  | 'anthropic_messages_json'
  | 'openai_images_json'
  | 'openai_images_multipart'
  | 'dmx_responses_json'
  | 'dmx_responses_image_json'
  | 'dmx_seedream_image_json'
  | 'dmx_wan_image_json'
  | 'dmx_qwen_image_json'
  | 'dmx_qwen_legacy_image_json'
  | 'dmx_z_image_json'
  | 'dmx_chat_image_json'
  | 'gemini_generate_content_json'
  | 'dmx_music_generation_json'
  | 'dmx_music_2_0_generation_json'
  | 'dmx_music_2_5_generation_json'
  | 'dmx_music_2_6_generation_json'
  | 'dmx_lyrics_generation_json'
  | 'dmx_vidu_q3_submit_json'
  | 'dmx_vidu_q3_image_submit_json'
  | 'dmx_vidu_q3_first_last_frame_submit_json'
  | 'dmx_vidu_q3_query_json'
  | 'dmx_vidu_q2_pro_first_last_frame_submit_json'
  | 'dmx_vidu_q2_ctv_reference_submit_json'
  | 'dmx_vidu_q2_query_json'
  | 'dmx_seedance_1_5_submit_json'
  | 'dmx_seedance_1_5_first_frame_submit_json'
  | 'dmx_seedance_1_5_first_last_frame_submit_json'
  | 'dmx_seedance_1_5_query_json'
  | 'dmx_seedance_2_0_submit_json'
  | 'dmx_seedance_2_0_first_frame_submit_json'
  | 'dmx_seedance_2_0_first_last_frame_submit_json'
  | 'dmx_seedance_2_0_reference_submit_json'
  | 'dmx_seedance_2_0_video_edit_submit_json'
  | 'dmx_seedance_2_0_video_extend_submit_json'
  | 'dmx_seedance_2_0_query_json'
  | 'dmx_minimax_hailuo_02_text_submit_json'
  | 'dmx_minimax_hailuo_02_first_frame_submit_json'
  | 'dmx_minimax_hailuo_02_first_last_frame_submit_json'
  | 'dmx_minimax_hailuo_2_3_text_submit_json'
  | 'dmx_minimax_hailuo_2_3_first_frame_submit_json'
  | 'dmx_minimax_hailuo_2_3_fast_first_frame_submit_json'
  | 'dmx_minimax_hailuo_query_json'
  | 'dmx_minimax_hailuo_get_json'
  | 'dmx_kling_v3_text_submit_json'
  | 'dmx_kling_v3_first_frame_submit_json'
  | 'dmx_kling_v3_first_last_frame_submit_json'
  | 'dmx_kling_v3_subject_control_submit_json'
  | 'dmx_kling_v3_multi_shot_image_submit_json'
  | 'dmx_kling_v3_query_json'
  | 'dmx_kling_v2_6_text_submit_json'
  | 'dmx_kling_v2_6_first_frame_submit_json'
  | 'dmx_kling_v2_6_first_last_frame_submit_json'
  | 'dmx_kling_v2_6_text_query_json'
  | 'dmx_kling_v2_6_image_query_json'
  | 'dmx_wan_2_6_text_submit_json'
  | 'dmx_wan_2_6_first_frame_submit_json'
  | 'dmx_wan_2_6_query_json'
  | 'dmx_wan_2_7_text_submit_json'
  | 'dmx_wan_2_7_first_frame_submit_json'
  | 'dmx_wan_2_7_first_last_frame_submit_json'
  | 'dmx_wan_2_7_video_continuation_submit_json'
  | 'dmx_wan_2_7_storyboard_grid_submit_json'
  | 'dmx_wan_2_7_multi_subject_reference_submit_json'
  | 'dmx_wan_2_7_query_json';

export type ModelResponseType =
  | 'openai_chat_message'
  | 'openai_response_output_text'
  | 'gemini_text_parts'
  | 'anthropic_content_blocks'
  | 'image_url_or_b64'
  | 'response_output_image'
  | 'qwen_legacy_image_results'
  | 'chat_output_image'
  | 'gemini_image_parts'
  | 'dmx_music_audio'
  | 'dmx_music_audio_sse'
  | 'dmx_lyrics_text'
  | 'dmx_vidu_q3_task'
  | 'dmx_vidu_q3_sse'
  | 'dmx_vidu_q2_task'
  | 'dmx_vidu_q2_sse'
  | 'dmx_seedance_1_5_task'
  | 'dmx_seedance_1_5_sse'
  | 'dmx_seedance_2_0_task'
  | 'dmx_seedance_2_0_result'
  | 'dmx_minimax_hailuo_task'
  | 'dmx_minimax_hailuo_query_result'
  | 'dmx_minimax_hailuo_file_result'
  | 'dmx_kling_v3_responses_task'
  | 'dmx_kling_v3_responses_result'
  | 'dmx_kling_v2_6_task'
  | 'dmx_kling_v2_6_text_sse'
  | 'dmx_kling_v2_6_image_sse'
  | 'dmx_wan_2_6_responses_task'
  | 'dmx_wan_2_6_responses_result'
  | 'dmx_wan_2_7_responses_task'
  | 'dmx_wan_2_7_responses_result';

export interface ModelTaskOperationEndpoint {
  method: 'GET' | 'POST';
  path: string;
  authStrategy: ModelInvocationAuthStrategy;
  contentType: 'application/json' | 'multipart/form-data';
  requestBodyType: ModelRequestBodyType;
  responseType: ModelResponseType;
}

export interface ModelTaskOperationSet {
  query: ModelTaskOperationEndpoint;
  result?: ModelTaskOperationEndpoint;
  download?: ModelTaskOperationEndpoint;
  cancel?: ModelTaskOperationEndpoint;
  uploads?: ModelTaskOperationEndpoint[];
}

export interface ModelOperationEndpoint {
  profileId: ModelOperationProfileId;
  executionMode: ModelExecutionMode;
  method: 'POST';
  path: string;
  authStrategy: ModelInvocationAuthStrategy;
  contentType: 'application/json' | 'multipart/form-data';
  requestBodyType: ModelRequestBodyType;
  responseType: ModelResponseType;
  requestDefaults?: Record<string, string | number | boolean>;
  task?: ModelTaskOperationSet;
}

export interface ToolModelRecord {
  id: string;
  providerId: string;
  remoteModelId: string;
  displayName: string;
  modelName: string;
  /** @deprecated legacy persisted field; normalize to modelName before UI use. */
  chineseName?: string;
  featureNote: string;
  category: ModelCategory;
  capabilities: ModelCapability[];
  functionTags: ModelFunctionTag[];
  operationTag: ModelFunctionTag;
  description: string;
  enabled: boolean;
  activeForTools: boolean;
  requiresProtocolReview: boolean;
  operation: ModelOperationEndpoint;
  createdAt: string;
}

export interface ModelVerificationEvidence {
  providerId: string;
  providerFingerprint: string;
  localModelId: string;
  remoteModelId: string;
  operationProfileId: ModelOperationProfileId;
  state: ModelVerificationState;
  checkedAt: string;
  conclusion: string;
}

export interface RemoteModelCandidate {
  id: string;
  providerId: string;
  remoteModelId: string;
  displayName: string;
  status: 'pending' | 'classified' | 'ignored' | 'conflict';
  /** Missing on legacy records means available; false hides it from capability add flows. */
  availableForBinding?: boolean;
  suggestedCategory: ModelCategory;
  suggestedCapabilities: ModelCapability[];
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface RemoteModelOption {
  id: string;
  providerId: string;
  remoteModelId: string;
  displayName: string;
  inferredCategory: ModelCategory;
  inferredTags: ModelFunctionTag[];
  inferredCapabilities: ModelCapability[];
}

export interface ProviderModelIndex {
  providerId: string;
  models: RemoteModelOption[];
  updatedAt: string;
  status?: ProviderModelIndexState;
  configRevision?: number;
}

export interface ApiSettingsState {
  /** Runtime state is always normalized to schema version 2. */
  schemaVersion?: 2;
  providers: ProviderCardState[];
  /** Persistent source of truth for the default provider. */
  defaultProviderId?: string | null;
  pendingModels: RemoteModelCandidate[];
  modelIndexes: ProviderModelIndex[];
  models: ToolModelRecord[];
  /** Monotonic Store revision; never contains request controllers or secrets. */
  stateRevision?: number;
  /** Runtime-only projection; stripped before serialization. */
  secretPresenceByProvider?: Record<string, ProviderSecretPresence>;
  /** Runtime-only exact-model connection states; stripped before serialization. */
  modelConnectionStates?: Record<string, ModelConnectionState>;
}

export type ApiSettingsLoadDiagnosticCode =
  | 'not-loaded'
  | 'settings-empty'
  | 'settings-loaded'
  | 'settings-migrated'
  | 'settings-migration-not-persisted'
  | 'storage-read-failed'
  | 'settings-parse-failed'
  | 'settings-migration-failed'
  | 'storage_denied'
  | 'corrupted'
  | 'migration_failed'
  | 'rollback_failed'
  | 'vault_mismatch'
  | 'concurrent_modification';

export interface ApiSettingsLoadDiagnostic {
  status: 'not-loaded' | 'loaded' | 'warning' | 'failed';
  code: ApiSettingsLoadDiagnosticCode;
  reason: string;
  occurredAt?: string;
  providerIds?: string[];
}

export interface ApiSettingsLoadResult {
  state: ApiSettingsState;
  diagnostic: ApiSettingsLoadDiagnostic;
  secretPresenceByProvider: Record<string, ProviderSecretPresence>;
}

/**
 * The serializable v2 contract is deliberately separate from ProviderCardState.
 * Runtime status and the Vault projection must not accidentally become storage.
 */
export interface ApiSettingsPersistedProviderV2 {
  id: string;
  profileId: ProviderProfileId;
  name: string;
  baseUrl: string;
  enabled: boolean;
  transportPolicy: ProviderTransportPolicy;
  modelListContractId: ModelListContractId;
  /** Only controlled URL/path overrides are persisted; arbitrary headers are not. */
  modelListPath?: string;
  modelsUrl?: string;
  modelListAccountId?: string;
  manualReviewRequired?: boolean;
  connectionState?: Exclude<ProviderConnectionState, 'running'>;
  lastRequestError?: ProviderRequestError;
  configRevision: number;
}

export interface ApiSettingsPersistedStateV2 {
  schemaVersion: 2;
  providers: ApiSettingsPersistedProviderV2[];
  defaultProviderId: string | null;
  pendingModels: RemoteModelCandidate[];
  modelIndexes: ProviderModelIndex[];
  models: ToolModelRecord[];
  stateRevision: number;
}

export interface ProviderDraftInput {
  name: string;
  baseUrl: string;
  profileId?: ProviderProfileId;
  apiKeyDraft?: string;
  modelListAccountId?: string;
  modelListContract?: ModelListContract;
}

export interface ManualModelInput {
  providerId: string;
  remoteModelId: string;
  displayName: string;
  modelName?: string;
  /** @deprecated legacy input alias; use modelName. */
  chineseName?: string;
  featureNote?: string;
  category: ModelCategory;
  capabilities: ModelCapability[];
  functionTag: ModelFunctionTag;
  operationProfileId?: ReasoningOperationProfileId;
  imageOperationProfileId?: ImageOperationProfileId;
  videoOperationProfileId?: VideoOperationProfileId;
  audioOperationProfileId?: AudioOperationProfileId;
  authStrategy?: ModelInvocationAuthStrategy;
  description: string;
}

export interface CallableModelConfig {
  endpoint: string;
  taskEndpoints?: {
    query: string;
    result?: string;
    download?: string;
    cancel?: string;
    uploads?: string[];
  };
  apiKey?: string;
  modelId: string;
  providerId: string;
  localModelId: string;
  lane: ModelCategory;
  operation: ModelOperationEndpoint;
}

export type CallableModelAvailabilityCode =
  | 'available'
  | 'settings-load-failed'
  | 'provider-missing'
  | 'provider-disabled'
  | 'model-missing'
  | 'operation-missing'
  | 'model-disabled'
  | 'model-inactive'
  | 'api-key-missing'
  | 'operation-profile-review'
  | 'adapter-missing'
  | 'verification-incomplete'
  | 'operation-profile-invalid';

export interface CallableModelAvailability {
  available: boolean;
  code: CallableModelAvailabilityCode;
  reason: string;
}

export interface BindableIndexedModelOption extends RemoteModelOption {
  functionTags: ModelFunctionTag[];
  operationProfileIds: ModelOperationProfileId[];
}

export interface BindIndexedModelInput {
  providerId: string;
  remoteModelId: string;
  functionTag: Extract<ModelFunctionTag, 'music_generation' | 'lyric_generation'>;
  operationProfileId?: AudioOperationProfileId;
}
