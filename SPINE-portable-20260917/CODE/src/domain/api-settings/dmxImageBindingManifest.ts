import {
  idrawReskinModelIssue,
  isIdrawRemoteModelId,
} from './idrawImageCatalog.ts';

export type DmxImageOperation =
  | 'text_to_image'
  | 'image_edit'
  | 'image_to_image'
  | 'image_fusion'
  | 'multi_turn_edit'
  | 'interleave'
  | 'group_generation'
  | 'interactive_edit'
  | 'vector_generation';

export type DmxProductOperation = 'text-to-image' | 'image-edit';
export type DmxImageBaselineVerdict = 'correct' | 'partial' | 'wrong' | 'unimplemented' | 'blocked-conflict';
export type DmxProductDisposition = 'product-target' | 'documented-only' | 'blocking-conflict' | 'retired';
export type DmxAuthStrategy = 'bearer' | 'raw-authorization' | 'x-goog-api-key';
export type DmxTransport = 'sync-json' | 'sse';

export const DMX_IMAGE_MANIFEST_REVISION = 'sha256-105391a5a8f307ac1535b6f3683bf3bdbc6a0fbac28f39f2bc91758b4709e3f9';

export type DmxImageSourcePage = {
  sourceId: string;
  kind: 'call' | 'note';
  exactRemoteModelIds: readonly string[];
  operation: DmxImageOperation | 'response_format_note';
  url: string;
};

export type DmxImageBinding = {
  bindingId: string;
  sourceId: string;
  sourceUrl: string;
  canonicalModelId: string;
  exactRemoteModelId: string;
  baselineVerdict: DmxImageBaselineVerdict;
  operation: DmxImageOperation;
  productOperation: DmxProductOperation | null;
  disposition: DmxProductDisposition;
  method: 'POST';
  path: string;
  authStrategy: DmxAuthStrategy;
  contentType: 'application/json' | 'multipart/form-data';
  requestCodecId: DmxRequestCodecId;
  resultCodecId: DmxResultCodecId;
  apiOperationProfileId: string;
  transport: DmxTransport;
  transportVariants: readonly DmxTransport[];
  maxReferenceCount: number;
  supportedSizes: readonly string[];
  supportsAlpha: boolean | null;
  /** Longer prompts are cut off by the model; null when its page states no limit. */
  maxPromptCharacters: number | null;
};

export type DmxRequestCodecId =
  | 'openai-images-json'
  | 'openai-images-multipart'
  | 'responses-image'
  | 'gemini-generate-content'
  | 'qwen3-responses'
  | 'chat-image';

export type DmxResultCodecId =
  | 'images-data'
  | 'responses-output-content'
  | 'seedream-lite-sync'
  | 'seedream-lite-sse'
  | 'gemini-parts'
  | 'qwen-legacy'
  | 'qwen3-choices'
  | 'chat-images';

type ModelFamily =
  | 'gpt15'
  | 'gpt2'
  | 'dalle3'
  | 'mai'
  | 'seedream5-5'
  | 'seedream5-pro'
  | 'seedream5-lite'
  | 'seedream4'
  | 'gemini'
  | 'wan'
  | 'qwen-legacy-generate'
  | 'qwen-legacy-edit'
  | 'qwen-responses'
  | 'qwen3'
  | 'qwen21'
  | 'minimax'
  | 'hunyuan'
  | 'wand'
  | 'z-image'
  | 'recraft'
  | 'agnes';

type ModelDefinition = {
  exactRemoteModelId: string;
  canonicalModelId: string;
  baselineVerdict: DmxImageBaselineVerdict;
  family: ModelFamily;
  operations: readonly DmxImageOperation[];
  maxReferenceCount: number;
  supportedSizes: readonly string[];
};

const SPINE_SIZES = ['1024x1024', '1024x1536', '1536x1024'] as const;
const GPT_IMAGE_SIZES = ['auto', ...SPINE_SIZES] as const;
const ONE_K_ONLY = ['1024x1024'] as const;
const GPT_IMAGE_2 = ['gpt-image-2', 'gpt-image-2-ssvip', 'gpt-image-2-03'] as const;
const GPT_IMAGE_25 = [
  'gpt-image-2.5-sunburst',
  'gpt-image-2.5-flare',
  'gpt-image-2.5-sunburst-cdx',
  'gpt-image-2.5-flare-cdx',
  'gpt-image-2.5-sunburst-ssvip',
  'gpt-image-2.5-flare-ssvip',
] as const;
const GPT_IMAGE_26 = [
  'gpt-image-2.6-sunburst',
  'gpt-image-2.6-flare',
  'gpt-image-2.6-sunburst-ssvip',
  'gpt-image-2.6-flare-ssvip',
  'gpt-image-2.6-sunburst-cdx',
  'gpt-image-2.6-flare-cdx',
] as const;
const GEMINI_31_FLASH = ['gemini-3.1-flash-image', 'gemini-3.1-flash-image-ssvip'] as const;
const GEMINI_31_FLASH_LITE = ['gemini-3.1-flash-lite-image', 'gemini-3.1-flash-lite-image-ssvip'] as const;
const GEMINI_3_PRO = ['gemini-3-pro-image', 'gemini-3-pro-image-ssvip'] as const;
const GEMINI_NB_21 = ['gemini-nano-banana-2.1', 'gemini-nano-banana-2.1-ssvip'] as const;
const GEMINI_NB_3 = ['gemini-nano-banana-3', 'gemini-nano-banana-3-ssvip'] as const;
const WAND_VEGA = ['wand-vega-image-lite', 'wand-vega-image-flash', 'wand-vega-image-pro', 'wand-vega-image-1.5-pro'] as const;

const MODELS: readonly ModelDefinition[] = [
  model('gpt-image-1.5', 'gpt-image-1.5', 'wrong', 'gpt15', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('dall-e-3', 'dall-e-3', 'unimplemented', 'dalle3', ['text_to_image'], 0),
  model('gpt-image-2', 'gpt-image-2', 'blocked-conflict', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2-ssvip', 'gpt-image-2', 'blocked-conflict', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2-03', 'gpt-image-2', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2.5-sunburst', 'gpt-image-2.5-sunburst', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2.5-sunburst-cdx', 'gpt-image-2.5-sunburst', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2.5-sunburst-ssvip', 'gpt-image-2.5-sunburst', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2.5-flare', 'gpt-image-2.5-flare', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2.5-flare-cdx', 'gpt-image-2.5-flare', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2.5-flare-ssvip', 'gpt-image-2.5-flare', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2.6-sunburst', 'gpt-image-2.6-sunburst', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2.6-sunburst-ssvip', 'gpt-image-2.6-sunburst', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2.6-sunburst-cdx', 'gpt-image-2.6-sunburst', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2.6-flare', 'gpt-image-2.6-flare', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2.6-flare-ssvip', 'gpt-image-2.6-flare', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('gpt-image-2.6-flare-cdx', 'gpt-image-2.6-flare', 'unimplemented', 'gpt2', ['text_to_image', 'image_edit'], 4, GPT_IMAGE_SIZES),
  model('MAI-Image-2.7', 'MAI-Image-2.7', 'unimplemented', 'mai', ['text_to_image', 'image_edit'], 5),
  model('MAI-Image-2.7-Flash', 'MAI-Image-2.7-Flash', 'unimplemented', 'mai', ['text_to_image', 'image_edit'], 5),
  model('doubao-seedream-5-5-261028', 'doubao-seedream-5-5-261028', 'unimplemented', 'seedream5-5', ['text_to_image', 'image_to_image'], 10),
  model('doubao-seedream-5-0-flash-260915', 'doubao-seedream-5-0-flash-260915', 'unimplemented', 'seedream5-pro', ['text_to_image', 'image_to_image', 'image_fusion'], 10),
  model('doubao-seedream-5-0-pro-260628', 'doubao-seedream-5-0-pro-260628', 'partial', 'seedream5-pro', ['text_to_image', 'image_to_image', 'image_fusion'], 10),
  model('doubao-seedream-5.0-lite', 'doubao-seedream-5.0-lite', 'partial', 'seedream5-lite', ['text_to_image', 'image_edit', 'image_fusion'], 14),
  model('doubao-seedream-4-5-251128', 'doubao-seedream-4-5-251128', 'partial', 'seedream4', ['text_to_image', 'image_to_image', 'image_fusion'], 10),
  model('doubao-seedream-4-0-250828', 'doubao-seedream-4-0-250828', 'partial', 'seedream4', ['text_to_image', 'image_to_image', 'image_fusion'], 10),
  model('doubao-seedream-4-0-20260415', 'doubao-seedream-4-0-250828', 'unimplemented', 'seedream4', ['text_to_image', 'image_to_image', 'image_fusion'], 10),
  model('gemini-nano-banana-3', 'gemini-nano-banana-3', 'unimplemented', 'gemini', ['text_to_image', 'image_edit', 'image_fusion', 'multi_turn_edit'], 14),
  model('gemini-nano-banana-3-ssvip', 'gemini-nano-banana-3', 'unimplemented', 'gemini', ['text_to_image', 'image_edit', 'image_fusion', 'multi_turn_edit'], 14),
  model('gemini-nano-banana-2.1', 'gemini-nano-banana-2.1', 'unimplemented', 'gemini', ['text_to_image', 'image_edit', 'image_fusion', 'multi_turn_edit'], 14),
  model('gemini-nano-banana-2.1-ssvip', 'gemini-nano-banana-2.1', 'unimplemented', 'gemini', ['text_to_image', 'image_edit', 'image_fusion', 'multi_turn_edit'], 14),
  model('gemini-3.1-flash-image', 'gemini-3.1-flash-image', 'partial', 'gemini', ['text_to_image', 'image_edit', 'image_fusion', 'multi_turn_edit'], 14),
  model('gemini-3.1-flash-image-ssvip', 'gemini-3.1-flash-image', 'unimplemented', 'gemini', ['text_to_image', 'image_edit', 'image_fusion', 'multi_turn_edit'], 14),
  model('gemini-3.1-flash-lite-image', 'gemini-3.1-flash-lite-image', 'partial', 'gemini', ['text_to_image', 'image_edit', 'image_fusion', 'multi_turn_edit'], 14),
  model('gemini-3.1-flash-lite-image-ssvip', 'gemini-3.1-flash-lite-image', 'unimplemented', 'gemini', ['text_to_image', 'image_edit', 'image_fusion', 'multi_turn_edit'], 14),
  model('gemini-3-pro-image', 'gemini-3-pro-image', 'partial', 'gemini', ['text_to_image', 'image_edit', 'image_fusion', 'multi_turn_edit'], 11),
  model('gemini-3-pro-image-ssvip', 'gemini-3-pro-image', 'unimplemented', 'gemini', ['text_to_image', 'image_edit', 'image_fusion', 'multi_turn_edit'], 11),
  model('gemini-2.5-flash-image', 'gemini-2.5-flash-image', 'partial', 'gemini', ['text_to_image', 'image_edit', 'image_fusion', 'multi_turn_edit'], 14),
  model('MiniMax-H3-Image', 'MiniMax-H3-Image', 'unimplemented', 'minimax', ['text_to_image', 'image_edit'], 16),
  model('MiniMax-H3-Image-Highspeed', 'MiniMax-H3-Image', 'unimplemented', 'minimax', ['text_to_image', 'image_edit'], 16),
  model('hy-image-v3.5-preview', 'hy-image-v3.5-preview', 'unimplemented', 'hunyuan', ['text_to_image', 'image_edit', 'multi_turn_edit'], 20),
  model('wand-vega-image-lite', 'wand-vega-image-lite', 'unimplemented', 'wand', ['text_to_image', 'image_to_image'], 10),
  model('wand-vega-image-flash', 'wand-vega-image-flash', 'unimplemented', 'wand', ['text_to_image', 'image_to_image'], 10),
  model('wand-vega-image-pro', 'wand-vega-image-pro', 'unimplemented', 'wand', ['text_to_image', 'image_to_image'], 10),
  model('wand-vega-image-1.5-pro', 'wand-vega-image-1.5-pro', 'unimplemented', 'wand', ['text_to_image', 'image_to_image'], 10),
  model('wan2.6-t2i', 'wan2.6-image', 'partial', 'wan', ['text_to_image'], 0),
  model('wan2.6-image', 'wan2.6-image', 'partial', 'wan', ['interleave', 'image_edit'], 4),
  model('wan2.7-image', 'wan2.7-image', 'partial', 'wan', ['text_to_image', 'image_edit', 'group_generation', 'interactive_edit'], 9),
  model('wan2.7-image-pro', 'wan2.7-image-pro', 'partial', 'wan', ['text_to_image', 'image_edit', 'group_generation', 'interactive_edit'], 9),
  model('qwen-image', 'qwen-image', 'partial', 'qwen-legacy-generate', ['text_to_image'], 0),
  model('qwen-image-edit', 'qwen-image-edit', 'partial', 'qwen-legacy-edit', ['image_edit'], 1),
  model('qwen-image-max', 'qwen-image-max', 'partial', 'qwen-responses', ['text_to_image'], 0),
  model('qwen-image-plus-2026-01-09', 'qwen-image-plus-2026-01-09', 'partial', 'qwen-responses', ['text_to_image'], 0),
  model('qwen-image-edit-max-2026-01-16', 'qwen-image-edit-max-2026-01-16', 'partial', 'qwen-responses', ['image_edit', 'image_fusion'], 3),
  model('qwen-image-edit-plus-20260226', 'qwen-image-edit-plus-20260226', 'partial', 'qwen-responses', ['image_edit', 'image_fusion'], 3),
  model('qwen-image-2.0', 'qwen-image-2.0', 'partial', 'qwen-responses', ['text_to_image', 'image_edit', 'image_fusion'], 3),
  model('qwen-image-2.0-pro', 'qwen-image-2.0-pro', 'partial', 'qwen-responses', ['text_to_image', 'image_edit', 'image_fusion'], 3),
  model('qwen-image-3.0', 'qwen-image-3.0', 'unimplemented', 'qwen3', ['text_to_image', 'image_edit'], 3),
  model('qwen-image-3.0-pro', 'qwen-image-3.0-pro', 'wrong', 'qwen3', ['text_to_image', 'image_edit'], 3),
  model('qwen-image-2.1-pro', 'qwen-image-2.1-pro', 'unimplemented', 'qwen21', ['text_to_image', 'image_to_image'], 10),
  model('qwen-image-2.1-turbo', 'qwen-image-2.1-turbo', 'unimplemented', 'qwen21', ['text_to_image', 'image_to_image'], 10),
  model('z-image-turbo', 'z-image-turbo', 'partial', 'z-image', ['text_to_image'], 0),
  model('recraft-v4.1-pro-vector', 'recraft-v4.1-pro-vector', 'unimplemented', 'recraft', ['vector_generation'], 0),
  model('agnes-image-2.5-flash', 'agnes-image-2.5-flash', 'unimplemented', 'agnes', ['text_to_image', 'image_to_image'], 16),
  model('agnes-image-2.1-flash', 'agnes-image-2.1-flash', 'wrong', 'agnes', ['text_to_image', 'image_to_image'], 1),
];

export const DMX_IMAGE_SOURCE_PAGES: readonly DmxImageSourcePage[] = [
  source(1, 'call', ['gpt-image-1.5', 'dall-e-3'], 'text_to_image', 'img-gpt-image-1.html'),
  source(2, 'call', ['gpt-image-1.5'], 'image_edit', 'gpt-image-edit.html'),
  source(3, 'call', GPT_IMAGE_2, 'text_to_image', 'gpt-image-2-text-to-image.html'),
  source(4, 'call', GPT_IMAGE_2, 'image_edit', 'gpt-image-2-image-edit.html'),
  source(5, 'call', ['doubao-seedream-5-0-pro-260628'], 'text_to_image', 'doubao-seedream-5-0-pro-260628-text-to-image.html'),
  source(6, 'call', ['doubao-seedream-5-0-pro-260628'], 'image_to_image', 'doubao-seedream-5-0-pro-260628-image-to-image.html'),
  source(7, 'call', ['doubao-seedream-5-0-pro-260628'], 'image_fusion', 'doubao-seedream-5-0-pro-260628-multi-image-fusion.html'),
  source(8, 'call', ['doubao-seedream-5.0-lite'], 'text_to_image', 'doubao-seedream-5.0-lite-t2i.html'),
  source(9, 'call', ['doubao-seedream-5.0-lite'], 'image_edit', 'doubao-seedream-5.0-lite-img-edit.html'),
  source(10, 'call', ['doubao-seedream-5.0-lite'], 'image_fusion', 'doubao-seedream-5.0-lite-Multi-image-fusion.html'),
  source(11, 'call', ['doubao-seedream-4-5-251128'], 'text_to_image', 'img-seedream-45-t2i.html'),
  source(12, 'call', ['doubao-seedream-4-5-251128'], 'image_to_image', 'img-seedream-45-i2i.html'),
  source(13, 'call', ['doubao-seedream-4-5-251128'], 'image_fusion', 'img-seedream-45-images.html'),
  source(14, 'call', ['doubao-seedream-4-0-250828', 'doubao-seedream-4-0-20260415'], 'text_to_image', 'img-seedream-40-t2i.html'),
  source(15, 'call', ['doubao-seedream-4-0-250828', 'doubao-seedream-4-0-20260415'], 'image_to_image', 'img-seedream-40-i2i.html'),
  source(16, 'call', ['doubao-seedream-4-0-250828', 'doubao-seedream-4-0-20260415'], 'image_fusion', 'img-seedream-40-images.html'),
  source(17, 'call', GEMINI_31_FLASH, 'text_to_image', 'gemini-3.1-flash-image-preview.html'),
  source(18, 'call', GEMINI_31_FLASH, 'image_edit', 'gemini-3.1-flash-image-preview-edit.html'),
  source(19, 'call', GEMINI_31_FLASH, 'image_fusion', 'gemini-3.1-flash-image-preview-images.html'),
  source(20, 'call', GEMINI_31_FLASH, 'multi_turn_edit', 'gemini-3.1-flash-image-preview-duolun.html'),
  source(21, 'call', GEMINI_31_FLASH_LITE, 'text_to_image', 'gemini-3.1-flash-lite-image.html'),
  source(22, 'call', GEMINI_31_FLASH_LITE, 'image_edit', 'gemini-3.1-flash-lite-image-edit.html'),
  source(23, 'call', GEMINI_31_FLASH_LITE, 'image_fusion', 'gemini-3.1-flash-lite-image-images.html'),
  source(24, 'call', GEMINI_31_FLASH_LITE, 'multi_turn_edit', 'gemini-3.1-flash-lite-image-duolun.html'),
  source(25, 'call', GEMINI_3_PRO, 'text_to_image', 'img-3pro-t2i.html'),
  source(26, 'call', GEMINI_3_PRO, 'image_edit', 'img-3pro-edit.html'),
  source(27, 'call', GEMINI_3_PRO, 'image_fusion', 'img-3pro-images.html'),
  source(28, 'call', GEMINI_3_PRO, 'multi_turn_edit', 'img-3pro-duolun.html'),
  source(29, 'note', ['gemini-3-pro-image'], 'response_format_note', 'gemini-3-pro-image-preview.html'),
  source(30, 'call', ['gemini-2.5-flash-image'], 'text_to_image', 'img-25flash-t2i.html'),
  source(31, 'call', ['gemini-2.5-flash-image'], 'image_edit', 'img-25flash-edit.html'),
  source(32, 'call', ['gemini-2.5-flash-image'], 'image_fusion', 'img-25flash-images.html'),
  source(33, 'call', ['gemini-2.5-flash-image'], 'multi_turn_edit', 'img-25flash-duolun.html'),
  source(34, 'call', ['wan2.6-t2i'], 'text_to_image', 'wan2.6-t2i.html'),
  source(35, 'call', ['wan2.6-image'], 'interleave', 'wan2.6-image-interleave.html'),
  source(36, 'call', ['wan2.6-image'], 'image_edit', 'wan2.6-image-edit.html'),
  source(37, 'call', ['wan2.7-image'], 'text_to_image', 'wan2.7-image-text-to-image.html'),
  source(38, 'call', ['wan2.7-image'], 'image_edit', 'wan2.7-image-image-editing.html'),
  source(39, 'call', ['wan2.7-image'], 'group_generation', 'wan2.7-image-group-generation.html'),
  source(40, 'call', ['wan2.7-image'], 'interactive_edit', 'wan2.7-image-interactive-edit.html'),
  source(41, 'call', ['wan2.7-image-pro'], 'text_to_image', 'wan2.7-image-pro-text-to-image.html'),
  source(42, 'call', ['wan2.7-image-pro'], 'image_edit', 'wan2.7-image-pro-image-editing.html'),
  source(43, 'call', ['wan2.7-image-pro'], 'group_generation', 'wan2.7-image-pro-group-image-generation.html'),
  source(44, 'call', ['wan2.7-image-pro'], 'interactive_edit', 'wan2.7-image-pro-interactive-edit.html'),
  source(45, 'call', ['qwen-image'], 'text_to_image', 'img-qwen-image.html'),
  source(46, 'call', ['qwen-image-edit'], 'image_edit', 'img-qwen-image-edit.html'),
  source(47, 'call', ['qwen-image-max'], 'text_to_image', 'qwen-image-max.html'),
  source(48, 'call', ['qwen-image-plus-2026-01-09'], 'text_to_image', 'qwen-image-plus-2026-01-09.html'),
  source(49, 'call', ['qwen-image-edit-max-2026-01-16'], 'image_edit', 'qwen-image-edit-max-2026-01-16-img-edit.html'),
  source(50, 'call', ['qwen-image-edit-max-2026-01-16'], 'image_fusion', 'qwen-image-edit-max-2026-01-16-mul.html'),
  source(51, 'call', ['qwen-image-edit-plus-20260226'], 'image_edit', 'qwen-image-edit-plus-20260226-img-edit.html'),
  source(52, 'call', ['qwen-image-edit-plus-20260226'], 'image_fusion', 'qwen-image-edit-plus-20260226-mul.html'),
  source(53, 'call', ['qwen-image-2.0'], 'text_to_image', 'qwen-image-2.0-text-to-image.html'),
  source(54, 'call', ['qwen-image-2.0'], 'image_edit', 'qwen-image-2.0-image-editing.html'),
  source(55, 'call', ['qwen-image-2.0'], 'image_fusion', 'qwen-image-2.0-multi-image-fusion.html'),
  source(56, 'call', ['qwen-image-2.0-pro'], 'text_to_image', 'qwen-image-2.0-pro-text-to-image.html'),
  source(57, 'call', ['qwen-image-2.0-pro'], 'image_edit', 'qwen-image-2.0-pro-image-edit.html'),
  source(58, 'call', ['qwen-image-2.0-pro'], 'image_fusion', 'qwen-image-2.0-pro-multi-image-fusion.html'),
  source(59, 'call', ['qwen-image-3.0'], 'text_to_image', 'qwen-image-3.0-text-to-image.html'),
  source(60, 'call', ['qwen-image-3.0'], 'image_edit', 'qwen-image-3.0-image-editing.html'),
  source(61, 'call', ['qwen-image-3.0-pro'], 'text_to_image', 'qwen-image-3.0-pro-text-to-image.html'),
  source(62, 'call', ['qwen-image-3.0-pro'], 'image_edit', 'qwen-image-3.0-pro-image-edit.html'),
  source(63, 'call', ['z-image-turbo'], 'text_to_image', 'z-image-turbo-t2i.html'),
  source(64, 'call', ['recraft-v4.1-pro-vector'], 'vector_generation', 'recraft-v4.1-pro-vector-vector-image.html'),
  source(65, 'call', ['agnes-image-2.1-flash'], 'text_to_image', 'agnes-image-21-flash-t2i.html'),
  source(66, 'call', ['agnes-image-2.1-flash'], 'image_to_image', 'agnes-image-21-flash-i2i.html'),
  source(67, 'call', GPT_IMAGE_25, 'text_to_image', 'gpt-image-2.5-text-to-image.html'),
  source(68, 'call', GPT_IMAGE_25, 'image_edit', 'gpt-image-2.5-image-edit.html'),
  // Added 2026-12-02. Not listed, because the app has no use for them: layer decomposition, MiniMax prompt
  // enhancement, and scidraw01 (scientific figures from one picture, delivered by a polled task).
  source(69, 'call', GPT_IMAGE_26, 'text_to_image', 'gpt-image-2.6-text-to-image.html'),
  source(70, 'call', GPT_IMAGE_26, 'image_edit', 'gpt-image-2.6-image-edit.html'),
  source(71, 'call', ['MAI-Image-2.7'], 'text_to_image', 'mai-image-2.7-text-to-image.html'),
  source(72, 'call', ['MAI-Image-2.7'], 'image_edit', 'mai-image-2.7-image-edit.html'),
  source(73, 'call', ['MAI-Image-2.7-Flash'], 'text_to_image', 'mai-image-2.7-flash-text-to-image.html'),
  source(74, 'call', ['MAI-Image-2.7-Flash'], 'image_edit', 'mai-image-2.7-flash-image-edit.html'),
  source(75, 'call', GEMINI_NB_21, 'text_to_image', 'gemini-nano-banana-2.1.html'),
  source(76, 'call', GEMINI_NB_21, 'image_edit', 'gemini-nano-banana-2.1-edit.html'),
  source(77, 'call', GEMINI_NB_21, 'image_fusion', 'gemini-nano-banana-2.1-images.html'),
  source(78, 'call', GEMINI_NB_21, 'multi_turn_edit', 'gemini-nano-banana-2.1-duolun.html'),
  source(79, 'call', ['doubao-seedream-5-5-261028'], 'text_to_image', 'doubao-seedream-5-5-261028-text-to-image.html'),
  source(80, 'call', ['doubao-seedream-5-5-261028'], 'image_to_image', 'doubao-seedream-5-5-261028-image-to-image.html'),
  source(81, 'call', ['doubao-seedream-5-0-flash-260915'], 'text_to_image', 'doubao-seedream-5-0-flash-260915-text-to-image.html'),
  source(82, 'call', ['doubao-seedream-5-0-flash-260915'], 'image_to_image', 'doubao-seedream-5-0-flash-260915-image-to-image.html'),
  source(83, 'call', ['doubao-seedream-5-0-flash-260915'], 'image_fusion', 'doubao-seedream-5-0-flash-260915-multi-image-fusion.html'),
  source(84, 'call', ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed'], 'text_to_image', 'MiniMax-H3-Image_Text_to_image.html'),
  source(85, 'call', ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed'], 'image_edit', 'MiniMax-H3-Image_Image_editing.html'),
  source(86, 'call', ['hy-image-v3.5-preview'], 'text_to_image', 'hy-image-v3.5-preview-text-to-image.html'),
  source(87, 'call', ['hy-image-v3.5-preview'], 'image_edit', 'hy-image-v3.5-preview-image-edit.html'),
  source(88, 'call', ['hy-image-v3.5-preview'], 'multi_turn_edit', 'hy-image-v3.5-preview-multi-turn-dialogue.html'),
  source(89, 'call', WAND_VEGA, 'text_to_image', 'wand-vega-image-text-to-image.html'),
  source(90, 'call', WAND_VEGA, 'image_to_image', 'wand-vega-image-image-to-image.html'),
  source(91, 'call', ['qwen-image-2.1-pro'], 'text_to_image', 'qwen-image-2.1-pro-text-to-image.html'),
  source(92, 'call', ['qwen-image-2.1-pro'], 'image_to_image', 'qwen-image-2.1-pro-image-to-image.html'),
  source(93, 'call', ['qwen-image-2.1-turbo'], 'text_to_image', 'qwen-image-2.1-turbo-text-to-image.html'),
  source(94, 'call', ['qwen-image-2.1-turbo'], 'image_to_image', 'qwen-image-2.1-turbo-image-to-image.html'),
  source(95, 'call', ['agnes-image-2.5-flash'], 'text_to_image', 'agnes-image-25-flash-t2i.html'),
  source(96, 'call', ['agnes-image-2.5-flash'], 'image_to_image', 'agnes-image-25-flash-i2i.html'),
  // Added 2026-12-22: Gemini Nano Banana 3 (and SSVIP). Specialized mask/upscale/svg/layers/perception/video pages are not used by the app.
  source(97, 'call', GEMINI_NB_3, 'text_to_image', 'gemini-nano-banana-3.html'),
  source(98, 'call', GEMINI_NB_3, 'image_edit', 'gemini-nano-banana-3-edit.html'),
  source(99, 'call', GEMINI_NB_3, 'image_fusion', 'gemini-nano-banana-3-images.html'),
  source(100, 'call', GEMINI_NB_3, 'multi_turn_edit', 'gemini-nano-banana-3-duolun.html'),
];

const MODEL_BY_ID = new Map(MODELS.map((entry) => [entry.exactRemoteModelId, entry]));

export const DMX_IMAGE_EXACT_MODELS = Object.freeze(
  MODELS.map((entry) => Object.freeze({
    exactRemoteModelId: entry.exactRemoteModelId,
    canonicalModelId: entry.canonicalModelId,
    baselineVerdict: entry.baselineVerdict,
    operations: [...entry.operations],
    maxReferenceCount: entry.maxReferenceCount,
    supportedSizes: [...entry.supportedSizes],
  })),
);

export const DMX_IMAGE_BINDINGS: readonly DmxImageBinding[] = Object.freeze(
  DMX_IMAGE_SOURCE_PAGES.flatMap((page) => page.kind === 'note' ? [] : page.exactRemoteModelIds.map((exactRemoteModelId) => createBinding(page, exactRemoteModelId))),
);

export const DMX_IMAGE_TRANSPORT_AUDIT = Object.freeze(
  DMX_IMAGE_BINDINGS.flatMap((binding) => binding.transportVariants.map((transport) => ({ bindingId: binding.bindingId, transport }))),
);

export const CUSTOM_RESKIN_IMAGE_PROFILES = Object.freeze([
  'openai.images.edit.v1',
  'gemini.generate-content-image.v1beta',
  'dmx.seedream.responses-image.v1',
  'dmx.wan.responses-image.v1',
] as const);

export type CustomReskinImageProfileId = (typeof CUSTOM_RESKIN_IMAGE_PROFILES)[number];

export function isCustomReskinImageProfileId(value: unknown): value is CustomReskinImageProfileId {
  return typeof value === 'string' && (CUSTOM_RESKIN_IMAGE_PROFILES as readonly string[]).includes(value);
}

function createCustomFamilyImageBinding(
  remoteModelId: string,
  operation: DmxProductOperation,
  customProfileId: CustomReskinImageProfileId,
): DmxImageBinding {
  const exact = remoteModelId.trim();
  const family: ModelFamily =
    customProfileId === 'gemini.generate-content-image.v1beta'
      ? 'gemini'
      : customProfileId === 'dmx.seedream.responses-image.v1'
        ? 'seedream5-pro'
        : customProfileId === 'dmx.wan.responses-image.v1'
          ? 'wan'
          : 'gpt2';
  const dmxOp: DmxImageOperation = operation === 'text-to-image' ? 'text_to_image' : 'image_edit';
  const proto = protocolFor(family, dmxOp);
  const maxRef = family === 'gemini' ? 14 : family === 'seedream5-pro' ? 10 : family === 'wan' ? 9 : 4;
  return {
    bindingId: `dmx-custom-${safeId(customProfileId)}-${safeId(exact)}-${safeId(dmxOp)}`,
    sourceId: 'DMX-IMG-CUSTOM',
    sourceUrl: 'https://doc.dmxapi.cn',
    canonicalModelId: exact,
    exactRemoteModelId: exact,
    baselineVerdict: 'correct',
    operation: dmxOp,
    productOperation: operation,
    disposition: 'product-target',
    method: 'POST',
    ...proto,
    transportVariants: [proto.transport],
    maxReferenceCount: operation === 'text-to-image' ? 0 : maxRef,
    supportedSizes: family === 'gpt2' ? GPT_IMAGE_SIZES : SPINE_SIZES,
    supportsAlpha: family === 'gpt2' ? true : null,
    maxPromptCharacters: family === 'gpt2' ? 32000 : null,
  };
}

export function resolveDmxImageBinding(
  remoteModelId: string,
  operation: DmxProductOperation,
  customOperationProfileId?: string,
): DmxImageBinding | null {
  const candidates = DMX_IMAGE_BINDINGS.filter((entry) => entry.exactRemoteModelId === remoteModelId.trim() && entry.productOperation === operation);
  const order: readonly DmxImageOperation[] = operation === 'text-to-image'
    ? ['text_to_image']
    : ['image_edit', 'image_to_image', 'image_fusion'];
  const exactMatch = [...candidates].sort((left, right) => order.indexOf(left.operation) - order.indexOf(right.operation))[0] ?? null;
  if (exactMatch) return exactMatch;
  if (
    remoteModelId.trim() &&
    !MODEL_BY_ID.has(remoteModelId.trim()) &&
    isCustomReskinImageProfileId(customOperationProfileId)
  ) {
    return createCustomFamilyImageBinding(remoteModelId, operation, customOperationProfileId);
  }
  return null;
}

export function evaluateDmxImageBindingEligibility(
  binding: DmxImageBinding | null,
  input: {
    requestCodecRegistered: boolean;
    resultCodecRegistered: boolean;
    apiBindingEnabled: boolean;
    configFresh: boolean;
    preflightPassed: boolean;
    feeBatchAuthorized: boolean;
    explicitExecutionAction: boolean;
  },
) {
  const reasons: string[] = [];
  if (!binding) reasons.push('DMX_IMAGE_BINDING_UNKNOWN');
  else {
    if (binding.disposition === 'blocking-conflict') reasons.push('DMX_IMAGE_BINDING_CONFLICT');
    if (binding.disposition === 'documented-only') reasons.push('DMX_IMAGE_BINDING_DOCUMENTED_ONLY');
    if (binding.disposition === 'retired') reasons.push('DMX_IMAGE_BINDING_RETIRED');
  }
  if (!input.requestCodecRegistered) reasons.push('DMX_IMAGE_REQUEST_CODEC_UNAVAILABLE');
  if (!input.resultCodecRegistered) reasons.push('DMX_IMAGE_RESULT_CODEC_UNAVAILABLE');
  if (!input.apiBindingEnabled) reasons.push('DMX_IMAGE_API_BINDING_DISABLED');
  if (!input.configFresh) reasons.push('DMX_IMAGE_CONFIG_STALE');
  if (!input.preflightPassed) reasons.push('DMX_IMAGE_PREFLIGHT_FAILED');
  if (!input.feeBatchAuthorized) reasons.push('DMX_IMAGE_FEE_BATCH_REQUIRED');
  if (!input.explicitExecutionAction) reasons.push('DMX_IMAGE_EXECUTION_ACTION_REQUIRED');
  return { eligible: reasons.length === 0, reasonCodes: [...new Set(reasons)].sort() };
}

export function validateDmxImageContractManifest() {
  const callPages = DMX_IMAGE_SOURCE_PAGES.filter((entry) => entry.kind === 'call');
  const notePages = DMX_IMAGE_SOURCE_PAGES.filter((entry) => entry.kind === 'note');
  const sourceIds = new Set(DMX_IMAGE_SOURCE_PAGES.map((entry) => entry.sourceId));
  const sourceUrls = new Set(DMX_IMAGE_SOURCE_PAGES.map((entry) => entry.url));
  const exactIds = new Set(MODELS.map((entry) => entry.exactRemoteModelId));
  const canonicalIds = new Set(MODELS.map((entry) => entry.canonicalModelId));
  const canonicalAssociations = new Set(DMX_IMAGE_BINDINGS.map((entry) => `${entry.sourceId}\0${entry.canonicalModelId}`));
  const bindingIds = new Set(DMX_IMAGE_BINDINGS.map((entry) => entry.bindingId));
  if (notePages.length !== 1 || callPages.length !== DMX_IMAGE_SOURCE_PAGES.length - 1) throw new Error('DMX_IMAGE_SOURCE_COUNT_INVALID');
  if (sourceIds.size !== DMX_IMAGE_SOURCE_PAGES.length || sourceUrls.size !== DMX_IMAGE_SOURCE_PAGES.length) throw new Error('DMX_IMAGE_SOURCE_UNIQUENESS_INVALID');
  if (exactIds.size !== MODELS.length || MODELS.some((entry) => !DMX_IMAGE_BINDINGS.some((binding) => binding.exactRemoteModelId === entry.exactRemoteModelId))) throw new Error('DMX_IMAGE_MODEL_COUNT_INVALID');
  if (bindingIds.size !== DMX_IMAGE_BINDINGS.length) throw new Error('DMX_IMAGE_BINDING_COUNT_INVALID');
  return { sourcePages: DMX_IMAGE_SOURCE_PAGES.length, callPages: callPages.length, notePages: notePages.length, canonicalModels: canonicalIds.size, exactModels: exactIds.size, canonicalAssociations: canonicalAssociations.size, exactBindings: DMX_IMAGE_BINDINGS.length, transportRecords: DMX_IMAGE_TRANSPORT_AUDIT.length };
}

function model(
  exactRemoteModelId: string,
  canonicalModelId: string,
  baselineVerdict: DmxImageBaselineVerdict,
  family: ModelFamily,
  operations: readonly DmxImageOperation[],
  maxReferenceCount: number,
  supportedSizes: readonly string[] = SPINE_SIZES,
): ModelDefinition {
  return { exactRemoteModelId, canonicalModelId, baselineVerdict, family, operations, maxReferenceCount, supportedSizes };
}

function source(
  ordinal: number,
  kind: DmxImageSourcePage['kind'],
  exactRemoteModelIds: readonly string[],
  operation: DmxImageSourcePage['operation'],
  slug: string,
): DmxImageSourcePage {
  return { sourceId: `DMX-IMG-SRC-${String(ordinal).padStart(3, '0')}`, kind, exactRemoteModelIds, operation, url: `https://doc.dmxapi.cn/${slug}` };
}

function createBinding(page: DmxImageSourcePage, exactRemoteModelId: string): DmxImageBinding {
  const definition = MODEL_BY_ID.get(exactRemoteModelId);
  if (!definition || page.operation === 'response_format_note' || !definition.operations.includes(page.operation)) throw new Error(`DMX_IMAGE_MODEL_OPERATION_MISSING:${page.sourceId}:${exactRemoteModelId}`);
  const protocol = protocolFor(definition.family, page.operation);
  const productOperation = productOperationFor(page.operation);
  // Baseline verdicts describe the old audit, not current execution support.
  // DMX documents GPT Image 2/2.5 with Images JSON/multipart and Bearer auth.
  // Each binding sends its exact configured ID; the ssvip recommendation is
  // not an alias and does not disable either documented ID (2026-09-12).
  const disposition: DmxProductDisposition = productOperation === null
    ? 'documented-only'
    : 'product-target';
  const transportVariants: readonly DmxTransport[] = definition.family === 'seedream5-lite' ? ['sync-json', 'sse'] : [protocol.transport];
  return {
    bindingId: `dmx-image-${page.sourceId.slice(-3)}-${safeId(exactRemoteModelId)}-${safeId(page.operation)}`,
    sourceId: page.sourceId,
    sourceUrl: page.url,
    canonicalModelId: definition.canonicalModelId,
    exactRemoteModelId,
    baselineVerdict: definition.baselineVerdict,
    operation: page.operation,
    productOperation,
    disposition,
    method: 'POST',
    ...protocol,
    transportVariants,
    maxReferenceCount: definition.maxReferenceCount,
    // MAI editing takes no size and answers at 1024×1024.
    supportedSizes: definition.family === 'mai' && page.operation === 'image_edit' ? ONE_K_ONLY : definition.supportedSizes,
    // True when the model's page documents background opaque/transparent.
    supportsAlpha: ['gpt2', 'gpt15', 'seedream5-5'].includes(definition.family) || exactRemoteModelId === 'doubao-seedream-5-0-flash-260915' || exactRemoteModelId.startsWith('gemini-nano-banana-3') ? true : null,
    maxPromptCharacters: maxPromptCharacters(definition),
  };
}

/** Prompt limits as each page states them. */
function maxPromptCharacters({ family, exactRemoteModelId }: ModelDefinition): number | null {
  if (family === 'qwen-responses' || family === 'z-image') return 800;
  if (exactRemoteModelId === 'wan2.6-image') return 2000;
  if (exactRemoteModelId === 'wan2.6-t2i') return 2100;
  if (family === 'wan') return 5000;
  if (family === 'wand') return 8192;
  if (family === 'dalle3') return 4000;
  if (['gpt15', 'gpt2', 'minimax'].includes(family) || exactRemoteModelId === 'agnes-image-2.5-flash') return 32000;
  return null;
}

/** What every one-click reskin request may need from the model (see modules/reskin). */
const RESKIN_NEEDS = { references: 4, sizes: SPINE_SIZES, promptCharacters: 4000 };

/** Why one-click reskin cannot use this model, in words for the settings page; null when it can. */
export function reskinModelIssue(remoteModelId: string): string | null {
  if (isIdrawRemoteModelId(remoteModelId)) return idrawReskinModelIssue(remoteModelId);
  const bindings = DMX_IMAGE_BINDINGS.filter((entry) => entry.exactRemoteModelId === remoteModelId.trim());
  if (!bindings.length) return '项目还没有适配这个模型';
  if (bindings.every((entry) => entry.operation === 'vector_generation')) return '只出矢量图';
  const edit = resolveDmxImageBinding(remoteModelId, 'image-edit');
  if (!edit) return '只能文字生图，不能照参考图改图';
  if (edit.maxReferenceCount < RESKIN_NEEDS.references) return `最多收 ${edit.maxReferenceCount} 张参考图，换皮需要 ${RESKIN_NEEDS.references} 张`;
  if (RESKIN_NEEDS.sizes.some((size) => !edit.supportedSizes.includes(size))) return '改图时不能指定出图尺寸';
  if (edit.maxPromptCharacters !== null && edit.maxPromptCharacters < RESKIN_NEEDS.promptCharacters) return `提示词最多 ${edit.maxPromptCharacters} 字，换皮的会被截断`;
  return null;
}

function protocolFor(family: ModelFamily, operation: DmxImageOperation): Omit<DmxImageBinding, 'bindingId' | 'sourceId' | 'sourceUrl' | 'canonicalModelId' | 'exactRemoteModelId' | 'baselineVerdict' | 'operation' | 'productOperation' | 'disposition' | 'method' | 'transportVariants' | 'maxReferenceCount' | 'supportedSizes' | 'supportsAlpha' | 'maxPromptCharacters'> {
  if (family === 'gemini') return protocol('/v1beta/models/{model}:generateContent', 'x-goog-api-key', 'application/json', 'gemini-generate-content', 'gemini-parts', 'gemini.generate-content-image.v1beta');
  if (family === 'mai') return operation === 'image_edit'
    ? protocol('/mai/v1/images/edits', 'bearer', 'multipart/form-data', 'openai-images-multipart', 'images-data', 'dmx.mai.images-edit.v1')
    : protocol('/mai/v1/images/generations', 'bearer', 'application/json', 'openai-images-json', 'images-data', 'dmx.mai.images-generate.v1');
  if (family === 'seedream5-5') return protocol('/api/v3/images/generations', 'raw-authorization', 'application/json', 'openai-images-json', 'images-data', 'dmx.ark.images-generate.v3');
  if (family === 'minimax' || family === 'qwen21') return operation === 'text_to_image'
    ? protocol('/v1/images/generations', 'raw-authorization', 'application/json', 'openai-images-json', 'images-data', 'dmx.images-json.generate.v1')
    : protocol('/v1/images/edits', 'raw-authorization', 'application/json', 'openai-images-json', 'images-data', 'dmx.images-json.edit.v1');
  if (family === 'hunyuan' || family === 'wand') return protocol('/v1/images/generations', 'bearer', 'application/json', 'openai-images-json', 'images-data', 'dmx.images-json.reference.v1');
  if (family === 'recraft') return protocol('/v1/chat/completions', 'bearer', 'application/json', 'chat-image', 'chat-images', 'dmx.chat-image.v1');
  if (family === 'z-image') return protocol('/v1/responses', 'bearer', 'application/json', 'responses-image', 'responses-output-content', 'dmx.z-image.responses-image.v1');
  if (family === 'wan') return protocol('/v1/responses', 'raw-authorization', 'application/json', 'responses-image', 'responses-output-content', 'dmx.wan.responses-image.v1', operation === 'interleave' ? 'sse' : 'sync-json');
  if (family === 'qwen3') return protocol('/v1/responses', 'raw-authorization', 'application/json', 'qwen3-responses', 'qwen3-choices', 'dmx.responses-image.v1');
  if (family === 'qwen-responses') return protocol('/v1/responses', 'raw-authorization', 'application/json', 'responses-image', 'responses-output-content', 'dmx.qwen.responses-image.v1');
  if (family === 'qwen-legacy-generate') return protocol('/v1/images/generations', 'raw-authorization', 'application/json', 'openai-images-json', 'qwen-legacy', 'dmx.qwen.images-generate.v1');
  if (family === 'qwen-legacy-edit') return protocol('/v1/images/edits', 'raw-authorization', 'multipart/form-data', 'openai-images-multipart', 'images-data', 'dmx.qwen.images-edit.v1');
  if (family === 'seedream5-pro') return protocol('/v1/responses', 'raw-authorization', 'application/json', 'responses-image', 'images-data', 'dmx.seedream.responses-image.v1');
  if (family === 'seedream5-lite') return protocol('/v1/responses', 'raw-authorization', 'application/json', 'responses-image', 'seedream-lite-sync', 'dmx.seedream.responses-image.v1');
  if (family === 'seedream4') return protocol('/v1/images/generations', 'raw-authorization', 'application/json', 'openai-images-json', 'images-data', 'dmx.seedream.images-generate.v1');
  if (family === 'agnes') return protocol('/v1/images/generations', 'raw-authorization', 'application/json', 'openai-images-json', 'images-data', 'openai.images.generate.v1');
  if (family === 'gpt15' || family === 'dalle3') return protocol(operation === 'image_edit' ? '/v1/images/edits' : '/v1/images/generations', 'raw-authorization', operation === 'image_edit' ? 'multipart/form-data' : 'application/json', operation === 'image_edit' ? 'openai-images-multipart' : 'openai-images-json', 'images-data', operation === 'image_edit' ? 'openai.images.edit.v1' : 'openai.images.generate.v1');
  return protocol(operation === 'image_edit' ? '/v1/images/edits' : '/v1/images/generations', 'bearer', operation === 'image_edit' ? 'multipart/form-data' : 'application/json', operation === 'image_edit' ? 'openai-images-multipart' : 'openai-images-json', 'images-data', operation === 'image_edit' ? 'openai.images.edit.v1' : 'openai.images.generate.v1');
}

function protocol(
  path: string,
  authStrategy: DmxAuthStrategy,
  contentType: DmxImageBinding['contentType'],
  requestCodecId: DmxRequestCodecId,
  resultCodecId: DmxResultCodecId,
  apiOperationProfileId: string,
  transport: DmxTransport = 'sync-json',
) {
  return { path, authStrategy, contentType, requestCodecId, resultCodecId, apiOperationProfileId, transport };
}

function productOperationFor(operation: DmxImageOperation): DmxProductOperation | null {
  if (operation === 'text_to_image') return 'text-to-image';
  if (operation === 'image_edit' || operation === 'image_to_image' || operation === 'image_fusion') return 'image-edit';
  return null;
}

function safeId(value: string) { return value.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, ''); }

validateDmxImageContractManifest();
