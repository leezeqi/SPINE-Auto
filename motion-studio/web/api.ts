import type { RigProfile } from '../core/rig/types.ts';
import type { MotionSpec, ReviewReport } from '../core/motion-spec/types.ts';
import type { QaReport } from '../core/qa/gate.ts';

export type TemplateSummary = {
  id: string;
  name: string;
  source: 'builtin-readonly' | 'custom';
  recommended: boolean;
  skelFile: string;
  atlasFile: string;
  pages: string[];
  hasConfirmedProfile: boolean;
};

export type StudioConfig = {
  baseUrl: string;
  model: string;
  protocol: 'openai.responses.v1';
  defaultMaxReviewRounds: number;
  preferredSchemaMode: 'auto' | 'json_schema' | 'json_object';
  hasApiKey: boolean;
  apiKeyHint: string;
};

export type SavedMotionRecord = {
  id: string;
  templateId: string;
  mode: MotionSpec['sourceMode'];
  prompt: string;
  spec: MotionSpec;
  qa: QaReport;
  reviews: Array<{ round: number; report: ReviewReport; sheetDataUrl?: string }>;
  updatedAt?: string;
};

export type ResponsesProxyResult = {
  ok: boolean;
  model?: string;
  schemaMode?: string;
  latencyMs?: number;
  parsed?: unknown;
  rawText?: string;
  error?: string;
  status?: number;
};

export type ProbeResult = {
  ok: boolean;
  endpoint?: string;
  model?: string;
  schemaMode?: string;
  latencyMs?: number;
  multiImageOk?: boolean;
  parsed?: unknown;
  error?: string;
};

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const studioApi = {
  health: () => jsonFetch<{ ok: boolean; dataDir: string; readonlyBackupFound: boolean }>('/api/health'),
  getConfig: () => jsonFetch<StudioConfig>('/api/config'),
  saveConfig: (patch: Partial<StudioConfig> & { apiKey?: string; clearApiKey?: boolean }) =>
    jsonFetch<StudioConfig>('/api/config', { method: 'PUT', body: JSON.stringify(patch) }),
  probeAi: (draft?: { baseUrl?: string; model?: string; apiKey?: string }) =>
    jsonFetch<ProbeResult>('/api/ai/probe', { method: 'POST', body: JSON.stringify(draft ?? {}) }),
  callResponses: (body: {
    instructions: string;
    prompt: string;
    images: Array<{ dataUrl: string; detail?: 'low' | 'high' | 'auto' }>;
    schemaName: string;
    jsonSchema: Record<string, unknown>;
    maxOutputTokens?: number;
  }, signal?: AbortSignal) =>
    jsonFetch<ResponsesProxyResult>('/api/ai/responses', {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    }),
  listTemplates: () => jsonFetch<{ templates: TemplateSummary[] }>('/api/templates'),
  uploadTemplate: (payload: {
    id: string;
    name: string;
    skelName: string;
    atlasName: string;
    skelBase64: string;
    atlasText: string;
    pages: Array<{ name: string; base64: string }>;
  }) => jsonFetch<{ ok: boolean; template: TemplateSummary }>('/api/templates/upload', { method: 'POST', body: JSON.stringify(payload) }),
  async fetchTemplateAssets(tpl: TemplateSummary): Promise<{ skelBytes: Uint8Array; atlasText: string; pages: Record<string, Blob> }> {
    const enc = encodeURIComponent(tpl.id);
    const [skelRes, atlasRes, ...pageRes] = await Promise.all([
      fetch(`/api/templates/${enc}/file/skel`),
      fetch(`/api/templates/${enc}/file/atlas`),
      ...tpl.pages.map((p) => fetch(`/api/templates/${enc}/file/page?name=${encodeURIComponent(p)}`)),
    ]);
    if (!skelRes.ok || !atlasRes.ok) throw new Error(`读取模板 ${tpl.id} 失败`);
    const skelBytes = new Uint8Array(await skelRes.arrayBuffer());
    const atlasText = await atlasRes.text();
    const pages: Record<string, Blob> = {};
    for (let i = 0; i < tpl.pages.length; i += 1) {
      if (!pageRes[i].ok) throw new Error(`读取贴图 ${tpl.pages[i]} 失败`);
      pages[tpl.pages[i]] = await pageRes[i].blob();
    }
    return { skelBytes, atlasText, pages };
  },
  getRigProfile: (id: string) => jsonFetch<{ profile: RigProfile | null }>(`/api/rig-profiles/${encodeURIComponent(id)}`),
  saveRigProfile: (id: string, profile: RigProfile) =>
    jsonFetch<{ ok: boolean; profile: RigProfile }>(`/api/rig-profiles/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ profile }) }),
  listMotions: (templateId: string) => jsonFetch<{ motions: SavedMotionRecord[] }>(`/api/motions/${encodeURIComponent(templateId)}`),
  saveMotion: (templateId: string, record: Omit<SavedMotionRecord, 'updatedAt'>) =>
    jsonFetch<{ ok: boolean; motion: SavedMotionRecord }>(`/api/motions/${encodeURIComponent(templateId)}`, { method: 'POST', body: JSON.stringify(record) }),
  deleteMotion: (templateId: string, motionId: string) =>
    jsonFetch<{ ok: boolean }>(`/api/motions/${encodeURIComponent(templateId)}/${encodeURIComponent(motionId)}`, { method: 'DELETE' }),
};
