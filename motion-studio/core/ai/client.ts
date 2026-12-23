// OpenAI Responses API (openai.responses.v1) request builder & safe response parser.
// Pure helpers shared between host proxy and smoke tests (no secrets stored here).

export type ResponsesImageInput = {
  dataUrl: string;
  detail?: 'low' | 'high' | 'auto';
};

export type ResponsesRequestSpec = {
  model: string;
  instructions: string;
  prompt: string;
  images: ResponsesImageInput[];
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  maxOutputTokens?: number;
  useSchema?: boolean;
};

export function normalizeResponsesEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/u, '');
  if (!trimmed) throw new Error('请先填写中转站地址（Base URL）');
  if (!/^https:\/\//iu.test(trimmed) && !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/iu.test(trimmed)) {
    throw new Error('中转站地址仅允许 https:// 或本机 http://127.0.0.1 / localhost');
  }
  if (/\/responses$/iu.test(trimmed)) return trimmed;
  if (/\/v1$/iu.test(trimmed)) return `${trimmed}/responses`;
  return `${trimmed}/v1/responses`;
}

export function buildResponsesPayload(spec: ResponsesRequestSpec): Record<string, unknown> {
  const content: Array<Record<string, unknown>> = [
    { type: 'input_text', text: spec.prompt },
    ...spec.images.map((img) => ({
      type: 'input_image',
      image_url: img.dataUrl,
      detail: img.detail ?? 'auto',
    })),
  ];

  const payload: Record<string, unknown> = {
    model: spec.model,
    instructions: spec.instructions,
    input: [{ role: 'user', content }],
    max_output_tokens: spec.maxOutputTokens ?? 12000,
  };

  if (spec.useSchema !== false) {
    payload.text = {
      format: {
        type: 'json_schema',
        name: spec.schemaName,
        strict: false,
        schema: spec.jsonSchema,
      },
    };
  } else {
    payload.text = {
      format: { type: 'json_object' },
    };
  }
  return payload;
}

/** Extracts assistant text from either Responses top-level `output_text` or nested `output[].content[]`. */
export function extractResponsesText(body: unknown): string {
  if (!body || typeof body !== 'object') throw new Error('中转站返回空响应');
  const b = body as Record<string, unknown>;
  if (typeof b.output_text === 'string' && b.output_text.trim()) return b.output_text.trim();
  if (Array.isArray(b.output)) {
    const chunks: string[] = [];
    for (const item of b.output) {
      if (!item || typeof item !== 'object') continue;
      const msg = item as Record<string, unknown>;
      if (Array.isArray(msg.content)) {
        for (const part of msg.content) {
          if (!part || typeof part !== 'object') continue;
          const p = part as Record<string, unknown>;
          if ((p.type === 'output_text' || p.type === 'text') && typeof p.text === 'string') {
            chunks.push(p.text);
          }
        }
      } else if (typeof msg.text === 'string') {
        chunks.push(msg.text);
      }
    }
    if (chunks.length) return chunks.join('\n').trim();
  }
  // Defensive fallback if a relay wraps Chat Completions format.
  if (Array.isArray(b.choices) && b.choices[0] && typeof b.choices[0] === 'object') {
    const c = b.choices[0] as Record<string, unknown>;
    const message = c.message as Record<string, unknown> | undefined;
    if (typeof message?.content === 'string') return message.content.trim();
  }
  throw new Error('未在响应中找到文本输出字段（output_text / output[].content）');
}

/** Parses JSON robustly even if a relay ignores json_schema and wraps output in ```json fences. */
export function parseJsonFromModelText(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed);
    if (fenced) return JSON.parse(fenced[1].trim());
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error('模型输出无法解析为有效 JSON');
  }
}

export function looksLikeSchemaRejection(status: number, errorText: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return /json_schema|text\.format|response_format|schema|strict|unsupported.*format/iu.test(errorText);
}
