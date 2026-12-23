import { fetchProviderModelList } from './providerModelListClient';
import type { ProviderCardState, ProviderRequestErrorCode, ToolModelRecord } from './types';

export interface ModelConnectionProbeResult {
  status: 'pass' | 'fail';
  message: string;
  remoteModelId?: string;
  errorCode?: ProviderRequestErrorCode;
}

export interface ModelConnectionProbeTarget {
  id: string;
  providerId: string;
  remoteModelId: string;
}

export async function runModelConnectionProbe(
  provider: ProviderCardState,
  model: Pick<ToolModelRecord, 'providerId' | 'remoteModelId'>,
  apiKey: string | undefined,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  modelListFetcher: typeof fetchProviderModelList = fetchProviderModelList,
): Promise<ModelConnectionProbeResult> {
  if (model.providerId !== provider.id) {
    return { status: 'fail', message: '模型与中转站不匹配，请重新添加模型。' };
  }

  const remoteModelId = model.remoteModelId.trim();
  if (!remoteModelId) {
    return { status: 'fail', message: '模型 ID 为空，请重新添加模型。' };
  }

  const result = await modelListFetcher({
    providerId: provider.id,
    baseUrl: provider.baseUrl,
    profileId: provider.profileId,
    modelListContract: provider.modelListContract,
    apiKey,
    configRevision: provider.configRevision ?? 0,
    signal,
    fetchImpl,
  });
  if (!result.ok) {
    return { status: 'fail', message: result.error.message, errorCode: result.error.code };
  }

  return modelResultFromModelList(
    result.value.models.map((item) => item.remoteModelId),
    remoteModelId,
  );
}

export async function runModelGroupConnectionProbe(
  providers: ProviderCardState[],
  models: ModelConnectionProbeTarget[],
  readApiKey: (providerId: string) => string | undefined,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  modelListFetcher: typeof fetchProviderModelList = fetchProviderModelList,
): Promise<Record<string, ModelConnectionProbeResult>> {
  const results: Record<string, ModelConnectionProbeResult> = {};
  const modelsByProvider = new Map<string, ModelConnectionProbeTarget[]>();

  for (const model of models) {
    const group = modelsByProvider.get(model.providerId) ?? [];
    group.push(model);
    modelsByProvider.set(model.providerId, group);
  }

  await Promise.all(
    [...modelsByProvider.entries()].map(async ([providerId, providerModels]) => {
      const provider = providers.find((candidate) => candidate.id === providerId);
      if (!provider) {
        for (const model of providerModels) {
          results[model.id] = { status: 'fail', message: '找不到模型所属中转站。' };
        }
        return;
      }

      let probe: Awaited<ReturnType<typeof fetchProviderModelList>>;
      try {
        probe = await modelListFetcher({
          providerId: provider.id,
          baseUrl: provider.baseUrl,
          profileId: provider.profileId,
          modelListContract: provider.modelListContract,
          apiKey: readApiKey(provider.id),
          configRevision: provider.configRevision ?? 0,
          signal,
          fetchImpl,
        });
      } catch {
        for (const model of providerModels) {
          results[model.id] = { status: 'fail', message: '模型连通测试失败，请重试。' };
        }
        return;
      }

      for (const model of providerModels) {
        const remoteModelId = model.remoteModelId.trim();
        results[model.id] = remoteModelId
          ? probe.ok
            ? modelResultFromModelList(
                probe.value.models.map((item) => item.remoteModelId),
                remoteModelId,
              )
            : { status: 'fail', message: probe.error.message, errorCode: probe.error.code }
          : { status: 'fail', message: '模型 ID 为空，请重新添加模型。' };
      }
    }),
  );

  return results;
}

function modelResultFromModelList(
  remoteModelIds: string[],
  remoteModelId: string,
): ModelConnectionProbeResult {
  const isPresent = remoteModelIds.some((candidate) => candidate.trim() === remoteModelId);
  return isPresent
    ? { status: 'pass', message: '已连通' }
    : { status: 'fail', message: '中转站已连接，但模型列表中没有找到该模型。' };
}
