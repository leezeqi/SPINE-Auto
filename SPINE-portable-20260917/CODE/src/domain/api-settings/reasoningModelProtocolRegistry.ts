import type { ReasoningOperationProfileId } from './types';

export const REASONING_OPERATION_PROFILE_IDS: ReasoningOperationProfileId[] = [
  'openai.chat-completions.v1',
  'openai.responses.v1',
  'gemini.generate-content.v1beta',
  'anthropic.messages.v1',
];

export interface ReasoningModelProtocolEntry {
  remoteModelId: string;
  allowedProfileIds: ReasoningOperationProfileId[];
  recommendedProfileId: ReasoningOperationProfileId;
  evidenceSummary: string;
}

export interface ReasoningModelProtocolResolution {
  status: 'registered' | 'needs_confirmation';
  normalizedRemoteModelId: string;
  allowedProfileIds: ReasoningOperationProfileId[];
  recommendedProfileId?: ReasoningOperationProfileId;
  evidenceSummary: string;
}

const RESPONSES_EVIDENCE =
  'DMXAPI 官方 GPT 思考页登记了这个精确型号，并使用 Responses 协议。';
const CLAUDE_EVIDENCE =
  'DMXAPI 官方 Claude 思考页登记了这个精确型号，并使用 Claude Messages 协议。';
const GEMINI_EVIDENCE =
  'Gemini 官方 / 中转站已登记这个精确型号，使用原生 GenerateContent 协议。';
const CHAT_EVIDENCE =
  'DMXAPI 官方模型思考页登记了这个精确型号，并使用 Chat Completions 协议。';

const ENTRIES: ReasoningModelProtocolEntry[] = [
  ...entriesForProfile(
    [
      'gpt-5',
      'gpt-5.1',
      'gpt-5.2',
      'gpt-5.3',
      'gpt-5.4',
      'gpt-6.2-sol',
      'gpt-6.2-astra',
      'gpt-6.3-astra',
      'gpt-4.1',
      'gpt-4.1-mini',
      'gpt-4o',
      'gpt-4o-mini',
    ],
    'openai.responses.v1',
    RESPONSES_EVIDENCE,
  ),
  ...entriesForProfile(
    ['claude-opus-4-8', 'claude-opus-4-7', 'claude-sonnet-4-6', 'claude-3-7-sonnet-20250219'],
    'anthropic.messages.v1',
    CLAUDE_EVIDENCE,
  ),
  ...entriesForProfile(
    [
      'gemini-4-carbon',
      'gemini-4-neon',
      'gemini-helium',
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
      'gemini-3.6-flash',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-3.1-pro',
      'gemini-3.1-pro-preview',
      'gemini-3-flash',
      'gemini-3-flash-preview',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.5-pro',
      'gemini-2.0-flash',
      'gemma-4-31b-it',
      'gemma-4-26b-a4b-it',
    ],
    'gemini.generate-content.v1beta',
    GEMINI_EVIDENCE,
  ),
  ...entriesForProfile(
    [
      'qwen3.7-max',
      'qwen-vl-max',
      'qwen2.5-vl-72b-instruct',
      'doubao-seed-2-1-pro-260628',
      'doubao-1-5-vision-pro-32k',
      'deepseek-v4-pro',
      'deepseek-v4-flash',
      'deepseek-v4-pro-guan',
    ],
    'openai.chat-completions.v1',
    CHAT_EVIDENCE,
  ),
];

const ENTRY_BY_MODEL_ID = new Map(ENTRIES.map((entry) => [entry.remoteModelId, entry]));

const PROFILE_SUMMARIES: Record<ReasoningOperationProfileId, string> = {
  'openai.chat-completions.v1':
    '使用 messages 结构提交，适用于明确兼容 Chat Completions 的模型。',
  'openai.responses.v1': '使用 input 结构提交，并从 Responses 输出中读取文本结果。',
  'gemini.generate-content.v1beta':
    '模型 ID 位于请求地址，输入和结果都按 Gemini parts 结构处理。',
  'anthropic.messages.v1':
    '使用 Claude Messages 内容块提交，并在请求中明确最大输出长度。',
};

export function reasoningModelProtocolForRemoteModel(
  remoteModelId: string,
): ReasoningModelProtocolResolution {
  const normalizedRemoteModelId = normalizeRemoteModelId(remoteModelId);
  const entry = ENTRY_BY_MODEL_ID.get(normalizedRemoteModelId);
  if (!entry) {
    return {
      status: 'needs_confirmation',
      normalizedRemoteModelId,
      allowedProfileIds: [...REASONING_OPERATION_PROFILE_IDS],
      recommendedProfileId: undefined,
      evidenceSummary: '没有找到这个精确模型的协议登记，请选择并确认调用协议。',
    };
  }
  return {
    status: 'registered',
    normalizedRemoteModelId,
    allowedProfileIds: [...entry.allowedProfileIds],
    recommendedProfileId: entry.recommendedProfileId,
    evidenceSummary: entry.evidenceSummary,
  };
}

export function reasoningProtocolSummaryForProfile(profileId: ReasoningOperationProfileId) {
  return PROFILE_SUMMARIES[profileId];
}

/**
 * Automatically selects the best-fit reasoning protocol for any model ID (including brand-new
 * unregistered models) based on its provider profile and model family prefix, eliminating
 * manual "协议待确认" friction for beginners while keeping explicit overrides available.
 */
export function inferReasoningProtocolForProvider(
  remoteModelId: string,
  providerProfileId?: 'dmxapi' | 'openai-compatible' | 'gemini' | 'custom',
): ReasoningOperationProfileId {
  const exact = reasoningModelProtocolForRemoteModel(remoteModelId);
  if (exact.status === 'registered' && exact.recommendedProfileId) {
    // When calling via Official Gemini API, always use native Gemini GenerateContent.
    if (providerProfileId === 'gemini') return 'gemini.generate-content.v1beta';
    return exact.recommendedProfileId;
  }
  const lower = normalizeRemoteModelId(remoteModelId).replace(/^models\//u, '');
  if (providerProfileId === 'gemini' || lower.startsWith('gemini-') || lower.startsWith('gemma-')) {
    return 'gemini.generate-content.v1beta';
  }
  if (lower.startsWith('claude-')) {
    return 'anthropic.messages.v1';
  }
  if (providerProfileId === 'dmxapi' && /^(?:gpt-[56]|o[134](?:-|$))/iu.test(lower)) {
    return 'openai.responses.v1';
  }
  return 'openai.chat-completions.v1';
}

function entriesForProfile(
  remoteModelIds: string[],
  profileId: ReasoningOperationProfileId,
  evidenceSummary: string,
): ReasoningModelProtocolEntry[] {
  return remoteModelIds.map((remoteModelId) => ({
    remoteModelId,
    allowedProfileIds: [profileId],
    recommendedProfileId: profileId,
    evidenceSummary,
  }));
}

function normalizeRemoteModelId(remoteModelId: string) {
  return remoteModelId.trim().toLowerCase();
}
