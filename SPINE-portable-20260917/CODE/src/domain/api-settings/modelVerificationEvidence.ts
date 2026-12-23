import type {
  ModelVerificationEvidence,
  ModelVerificationState,
  ProviderCardState,
} from './types';

export const API_MODEL_VERIFICATION_STORAGE_KEY = 'gct.api.model-verification.v2';
const LEGACY_API_MODEL_VERIFICATION_STORAGE_KEY = 'gct.api.model-verification.v1';

export interface ModelVerificationEvidenceStore {
  list(): ModelVerificationEvidence[];
  find(
    providerId: string,
    providerFingerprint: string,
    localModelId: string,
    operationProfileId: string,
  ): ModelVerificationEvidence | null;
  save(evidence: ModelVerificationEvidence): void;
  markProviderStale(providerId: string, checkedAt: string): void;
  markModelStale(providerId: string, localModelId: string, checkedAt: string): void;
  clearProvider(providerId: string): void;
  clearModel(providerId: string, localModelId: string): void;
}

export class BrowserModelVerificationEvidenceStore implements ModelVerificationEvidenceStore {
  constructor(private readonly storage: Storage = window.localStorage) {}

  list(): ModelVerificationEvidence[] {
    try {
      const currentRaw = this.storage.getItem(API_MODEL_VERIFICATION_STORAGE_KEY);
      const raw = currentRaw ?? this.storage.getItem(LEGACY_API_MODEL_VERIFICATION_STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      const migrated = parsed.map(migrateLegacyEvidence).filter(isModelVerificationEvidence);
      if (currentRaw === null && raw !== null) this.write(migrated);
      return migrated;
    } catch {
      return [];
    }
  }

  find(
    providerId: string,
    providerFingerprint: string,
    localModelId: string,
    operationProfileId: string,
  ) {
    return (
      this.list().find(
        (item) =>
          item.providerId === providerId &&
          item.providerFingerprint === providerFingerprint &&
          item.localModelId === localModelId &&
          item.operationProfileId === operationProfileId,
      ) ?? null
    );
  }

  save(evidence: ModelVerificationEvidence) {
    const current = this.find(
      evidence.providerId,
      evidence.providerFingerprint,
      evidence.localModelId,
      evidence.operationProfileId,
    );
    if (
      (!current && evidence.state !== 'documented' && evidence.state !== 'blocked') ||
      (current && !canTransitionModelVerificationState(current.state, evidence.state))
    ) {
      throw new Error(`非法的模型验证状态跃迁：${current?.state ?? 'empty'} -> ${evidence.state}`);
    }

    const next = this.list().filter(
      (item) =>
        !(
          item.providerId === evidence.providerId &&
          item.providerFingerprint === evidence.providerFingerprint &&
          item.localModelId === evidence.localModelId &&
          item.operationProfileId === evidence.operationProfileId
      ),
    );
    next.push({
      ...evidence,
      conclusion: verificationConclusion(evidence.state),
    });
    this.write(next);
  }

  markProviderStale(providerId: string, checkedAt: string) {
    this.write(
      this.list().map((item) =>
        item.providerId === providerId
          ? {
              ...item,
              state: 'stale' as const,
              checkedAt,
              conclusion: 'Provider 连接合同已变化，原验证证据失效。',
            }
          : item,
      ),
    );
  }

  markModelStale(providerId: string, localModelId: string, checkedAt: string) {
    this.write(
      this.list().map((item) =>
        item.providerId === providerId && item.localModelId === localModelId
          ? {
              ...item,
              state: 'stale' as const,
              checkedAt,
              conclusion: '模型列表已不再包含该精确模型 ID，原验证证据失效。',
            }
          : item,
      ),
    );
  }

  clearProvider(providerId: string) {
    this.write(this.list().filter((item) => item.providerId !== providerId));
  }

  clearModel(providerId: string, localModelId: string) {
    this.write(
      this.list().filter(
        (item) => !(item.providerId === providerId && item.localModelId === localModelId),
      ),
    );
  }

  private write(evidence: ModelVerificationEvidence[]) {
    this.storage.setItem(API_MODEL_VERIFICATION_STORAGE_KEY, JSON.stringify(evidence));
  }
}

export function providerVerificationFingerprint(
  provider: Pick<ProviderCardState, 'baseUrl' | 'profileId' | 'modelListContract'>,
) {
  const contract = provider.modelListContract;
  const source = JSON.stringify({
    baseUrl: provider.baseUrl.trim().replace(/\/+$/, ''),
    profileId: provider.profileId,
    modelListContract: {
      method: contract.method,
      path: contract.path,
      modelsUrl: contract.modelsUrl ?? '',
      authStrategy: contract.authStrategy,
      responseShape: contract.responseShape,
      headers: contract.headers.map((header) => ({
        name: header.name.trim().toLowerCase(),
        valueSource: header.valueSource,
        value: header.valueSource === 'static' ? (header.value ?? '') : '',
      })),
    },
  });
  return `provider:${fnv1a(source)}`;
}

export function canTransitionModelVerificationState(
  current: ModelVerificationState,
  next: ModelVerificationState,
) {
  if (current === next) return true;
  if (next === 'stale' || next === 'blocked') return true;
  if (current === 'stale' || current === 'blocked') return next === 'documented';
  if (current === 'fixture_verified' && next === 'live_verified') return true;
  return VERIFICATION_ORDER.indexOf(next) === VERIFICATION_ORDER.indexOf(current) + 1;
}

export function isCallableVerificationState(state: ModelVerificationState) {
  return ['fixture_verified', 'live_safe_verified', 'live_verified'].includes(state);
}

export function verificationConclusion(state: ModelVerificationState) {
  return VERIFICATION_CONCLUSIONS[state];
}

const VERIFICATION_ORDER: readonly ModelVerificationState[] = [
  'documented',
  'indexed',
  'fixture_verified',
  'live_safe_verified',
  'live_verified',
];

const VERIFICATION_STATES = new Set<ModelVerificationState>([
  ...VERIFICATION_ORDER,
  'stale',
  'blocked',
]);

const VERIFICATION_CONCLUSIONS: Record<ModelVerificationState, string> = {
  documented: '已记录接口文档事实，尚不可调用。',
  indexed: '当前 Provider 模型索引包含该模型，尚不可调用。',
  fixture_verified: '请求、响应 fixture 与本地 Adapter 合同已通过，尚未执行真实生成。',
  live_safe_verified: '当前连接已通过不触发生成的安全验证。',
  live_verified: '当前模型与 Profile 已通过授权的最小真实调用。',
  stale: 'Provider 连接合同已变化，原验证证据失效。',
  blocked: '当前模型与 Profile 被领域闸门阻断。',
};

function migrateLegacyEvidence(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const item = value as Record<string, unknown>;
  if (item.state !== 'callable_non_live') return value;
  return {
    ...item,
    state: 'indexed',
    conclusion: VERIFICATION_CONCLUSIONS.indexed,
  };
}

function isModelVerificationEvidence(value: unknown): value is ModelVerificationEvidence {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<ModelVerificationEvidence>;
  return Boolean(
    typeof item.providerId === 'string' &&
      typeof item.providerFingerprint === 'string' &&
      typeof item.localModelId === 'string' &&
      typeof item.remoteModelId === 'string' &&
      typeof item.operationProfileId === 'string' &&
      item.state &&
      VERIFICATION_STATES.has(item.state) &&
      typeof item.checkedAt === 'string' &&
      typeof item.conclusion === 'string',
  );
}

function fnv1a(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
