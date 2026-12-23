import type {
  ModelOperationProfileId,
  ProviderCardState,
  ToolModelRecord,
} from './types';

export type ProviderCapabilityState =
  | 'supported'
  | 'partial'
  | 'blocked'
  | 'not-applicable';

export interface ProviderCapabilityConclusion {
  state: ProviderCapabilityState;
  reason: string;
}

export interface ProviderAsyncProtocolContract {
  profileId: ModelOperationProfileId;
  queryMethod: 'GET' | 'POST';
  queryPath: string;
  modelIds: string[];
  valid: boolean;
  reason: string;
}

export interface ProviderCapabilityMatrix {
  providerId: string;
  providerCrud: ProviderCapabilityConclusion;
  connectionProbe: ProviderCapabilityConclusion;
  modelDiscovery: ProviderCapabilityConclusion;
  asyncProtocolProbe: ProviderCapabilityConclusion;
  asyncContracts: ProviderAsyncProtocolContract[];
}

/**
 * Maps the Hero8152 Provider behaviours onto the formal React contracts.
 * This is deliberately derived and credential-free: it validates registered
 * operation contracts without auto-detecting a Provider kind or persisting a
 * second capability Store.
 */
export function buildProviderCapabilityMatrix(
  provider: ProviderCardState,
  models: readonly ToolModelRecord[],
): ProviderCapabilityMatrix {
  const providerModels = models.filter((model) => model.providerId === provider.id);
  const asyncModels = providerModels.filter((model) => model.operation.executionMode === 'async_job');
  const grouped = new Map<ModelOperationProfileId, ToolModelRecord[]>();
  for (const model of asyncModels) {
    const group = grouped.get(model.operation.profileId) ?? [];
    group.push(model);
    grouped.set(model.operation.profileId, group);
  }

  const asyncContracts = [...grouped.entries()]
    .map(([profileId, profileModels]): ProviderAsyncProtocolContract => {
      const query = profileModels[0]?.operation.task?.query;
      const consistent = Boolean(
        query &&
          profileModels.every(
            (model) =>
              model.operation.task?.query?.method === query.method &&
              model.operation.task?.query?.path === query.path &&
              model.operation.task?.query?.authStrategy === query.authStrategy &&
              model.operation.task?.query?.requestBodyType === query.requestBodyType &&
              model.operation.task?.query?.responseType === query.responseType,
          ),
      );
      return {
        profileId,
        queryMethod: query?.method ?? 'POST',
        queryPath: query?.path ?? '',
        modelIds: profileModels.map((model) => model.id).sort(),
        valid: Boolean(query?.path.trim() && consistent),
        reason: !query
          ? '异步 operation 缺少任务查询合同。'
          : !query.path.trim()
            ? '异步任务查询路径为空。'
            : !consistent
              ? '同一异步 profile 的查询合同不一致。'
              : '异步任务查询合同已登记；live 可达性仍需显式验证。',
      };
    })
    .sort((left, right) => left.profileId.localeCompare(right.profileId));

  const validAsyncCount = asyncContracts.filter((contract) => contract.valid).length;
  const asyncProtocolProbe: ProviderCapabilityConclusion = !asyncContracts.length
    ? {
        state: 'not-applicable',
        reason: '当前 Provider 没有已绑定的异步模型。',
      }
    : validAsyncCount === asyncContracts.length
      ? {
          state: 'supported',
          reason: `已登记 ${validAsyncCount} 个异步协议合同；不会用猜测结果改写 Provider 类型。`,
        }
      : validAsyncCount
        ? {
            state: 'partial',
            reason: `${validAsyncCount}/${asyncContracts.length} 个异步协议合同有效。`,
          }
        : {
            state: 'blocked',
            reason: '已绑定异步模型，但没有可验证的任务查询合同。',
          };

  const providerBlocked = !provider.enabled || provider.manualReviewRequired;
  return {
    providerId: provider.id,
    providerCrud: {
      state: provider.manualReviewRequired ? 'blocked' : 'supported',
      reason: provider.manualReviewRequired
        ? 'Provider 合同等待人工复核，不能启用。'
        : '由 ApiSettingsStore 的新增、编辑、启停、排序和删除命令负责。',
    },
    connectionProbe: {
      state: providerBlocked ? 'blocked' : 'supported',
      reason: providerBlocked
        ? 'Provider 已停用或等待人工复核。'
        : '由现有连接测试命令和统一错误码负责。',
    },
    modelDiscovery: {
      state: providerBlocked ? 'blocked' : 'supported',
      reason: providerBlocked
        ? 'Provider 已停用或等待人工复核。'
        : '由 ProviderModelListClient 拉取、去重、分类并保留稳定远端 ID。',
    },
    asyncProtocolProbe: providerBlocked
      ? { state: 'blocked', reason: 'Provider 已停用或等待人工复核。' }
      : asyncProtocolProbe,
    asyncContracts,
  };
}
