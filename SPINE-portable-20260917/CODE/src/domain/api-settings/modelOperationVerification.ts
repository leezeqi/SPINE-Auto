import { providerVerificationFingerprint } from './modelVerificationEvidence';
import type {
  ModelFunctionTag,
  ModelOperationProfileId,
  ModelVerificationState,
  ProviderCardState,
  ToolModelRecord,
} from './types';

export const API_MODEL_OPERATION_VERIFICATION_REQUEST_STORAGE_KEY =
  'gct.api.model-operation-verification-request.v1';

export interface ModelOperationVerificationTarget {
  providerId: string;
  providerFingerprint: string;
  localModelId: string;
  remoteModelId: string;
  operationProfileId: ModelOperationProfileId;
  operationTag: ModelFunctionTag;
}

export interface ModelOperationVerificationRequest extends ModelOperationVerificationTarget {
  schemaVersion: 1;
  requestId: string;
  targetFingerprint: string;
  status: 'awaiting_authorization';
  createdAt: string;
}

export interface ModelOperationVerificationAuthorization {
  requestId: string;
  targetFingerprint: string;
  providerId: string;
  localModelId: string;
  operationProfileId: ModelOperationProfileId;
  operationTag: ModelFunctionTag;
  acceptsPossibleCost: boolean;
  approvedAt: string;
}

export interface ModelOperationVerificationExecutor {
  execute(request: ModelOperationVerificationRequest, signal: AbortSignal): Promise<void>;
}

export interface ModelOperationVerificationRequestStore {
  list(): ModelOperationVerificationRequest[];
  save(request: ModelOperationVerificationRequest): void;
  remove(requestId: string): void;
}

export type ModelOperationVerificationExecutionResult =
  | { status: 'verified'; checkedAt: string; message: string }
  | {
      status: 'failed' | 'cancelled' | 'timeout';
      code: 'operation-failed' | 'evidence-write-failed' | 'cancelled' | 'timeout';
      message: string;
    };

export class BrowserModelOperationVerificationRequestStore
implements ModelOperationVerificationRequestStore {
  constructor(private readonly storage: Storage = window.localStorage) {}

  list() {
    try {
      const raw = this.storage.getItem(API_MODEL_OPERATION_VERIFICATION_REQUEST_STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter(isModelOperationVerificationRequest) : [];
    } catch {
      return [];
    }
  }

  save(request: ModelOperationVerificationRequest) {
    if (!isModelOperationVerificationRequest(request)) {
      throw new ModelOperationVerificationError(
        'invalid-request',
        '真实 operation 验证请求不完整，不能保存。',
      );
    }
    const next = this.list().filter(
      (item) =>
        item.requestId !== request.requestId &&
        !(
          item.providerId === request.providerId &&
          item.localModelId === request.localModelId &&
          item.operationProfileId === request.operationProfileId &&
          item.operationTag === request.operationTag
        ),
    );
    next.push(request);
    this.storage.setItem(
      API_MODEL_OPERATION_VERIFICATION_REQUEST_STORAGE_KEY,
      JSON.stringify(next),
    );
  }

  remove(requestId: string) {
    this.storage.setItem(
      API_MODEL_OPERATION_VERIFICATION_REQUEST_STORAGE_KEY,
      JSON.stringify(this.list().filter((item) => item.requestId !== requestId)),
    );
  }
}

export function createModelOperationVerificationRequest(
  provider: ProviderCardState,
  model: ToolModelRecord,
  options: { now?: Date; createId?: () => string } = {},
): ModelOperationVerificationRequest {
  if (model.providerId !== provider.id) {
    throw new ModelOperationVerificationError(
      'target-mismatch',
      '模型与中转站不匹配，不能准备真实 operation 验证。',
    );
  }
  const target: ModelOperationVerificationTarget = {
    providerId: provider.id,
    providerFingerprint: providerVerificationFingerprint(provider),
    localModelId: model.id,
    remoteModelId: model.remoteModelId,
    operationProfileId: model.operation.profileId,
    operationTag: model.operationTag,
  };
  return {
    schemaVersion: 1,
    requestId: (options.createId ?? defaultRequestId)(),
    ...target,
    targetFingerprint: modelOperationVerificationTargetFingerprint(target),
    status: 'awaiting_authorization',
    createdAt: (options.now ?? new Date()).toISOString(),
  };
}

export function modelOperationVerificationTargetFingerprint(
  target: ModelOperationVerificationTarget,
) {
  return `operation:${fnv1a(
    JSON.stringify({
      providerId: target.providerId,
      providerFingerprint: target.providerFingerprint,
      localModelId: target.localModelId,
      remoteModelId: target.remoteModelId,
      operationProfileId: target.operationProfileId,
      operationTag: target.operationTag,
    }),
  )}`;
}

export function modelOperationVerificationRequestMatches(
  request: ModelOperationVerificationRequest,
  provider: ProviderCardState,
  model: ToolModelRecord,
) {
  if (model.providerId !== provider.id) return false;
  const current = createTarget(provider, model);
  return (
    request.providerId === current.providerId &&
    request.providerFingerprint === current.providerFingerprint &&
    request.localModelId === current.localModelId &&
    request.remoteModelId === current.remoteModelId &&
    request.operationProfileId === current.operationProfileId &&
    request.operationTag === current.operationTag &&
    request.targetFingerprint === modelOperationVerificationTargetFingerprint(current)
  );
}

export async function executeAuthorizedModelOperationVerification(input: {
  request: ModelOperationVerificationRequest;
  authorization: ModelOperationVerificationAuthorization;
  currentProvider: ProviderCardState;
  currentModel: ToolModelRecord;
  executor: ModelOperationVerificationExecutor;
  recordEvidence: (
    request: ModelOperationVerificationRequest,
    state: Extract<ModelVerificationState, 'live_verified'>,
    checkedAt: Date,
  ) => void | Promise<void>;
  timeoutMs?: number;
  signal?: AbortSignal;
  now?: () => Date;
}): Promise<ModelOperationVerificationExecutionResult> {
  assertAuthorization(input.request, input.authorization);
  if (
    !modelOperationVerificationRequestMatches(
      input.request,
      input.currentProvider,
      input.currentModel,
    )
  ) {
    throw new ModelOperationVerificationError(
      'target-stale',
      '中转站、模型、Profile 或 operation 已变化，请重新准备授权请求。',
    );
  }

  const controller = new AbortController();
  let timedOut = false;
  let executionSucceeded = false;
  const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 120_000, 1), 600_000);
  const abortFromCaller = () => controller.abort();
  if (input.signal?.aborted) controller.abort();
  else input.signal?.addEventListener('abort', abortFromCaller, { once: true });
  let rejectExecutionOnAbort = () => {};
  const executionAborted = new Promise<never>((_, reject) => {
    rejectExecutionOnAbort = () => reject(new Error('operation-verification-aborted'));
    controller.signal.addEventListener('abort', rejectExecutionOnAbort, { once: true });
  });
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    if (controller.signal.aborted) {
      return cancellationResult(timedOut);
    }
    await Promise.race([
      input.executor.execute(input.request, controller.signal),
      executionAborted,
    ]);
    executionSucceeded = true;
    clearTimeout(timeout);
    input.signal?.removeEventListener('abort', abortFromCaller);
    controller.signal.removeEventListener('abort', rejectExecutionOnAbort);
    const checkedAt = (input.now ?? (() => new Date()))();
    await input.recordEvidence(input.request, 'live_verified', checkedAt);
    return {
      status: 'verified',
      checkedAt: checkedAt.toISOString(),
      message: '当前模型、Profile 与 operation 已完成授权的最小真实调用验证。',
    };
  } catch {
    if (controller.signal.aborted) return cancellationResult(timedOut);
    return executionSucceeded
      ? {
          status: 'failed',
          code: 'evidence-write-failed',
          message: '真实调用已返回，但验证证据未能保存；当前不能标记为已验证。',
        }
      : {
          status: 'failed',
          code: 'operation-failed',
          message: '真实 operation 验证失败；未提升模型验证证据。',
        };
  } finally {
    clearTimeout(timeout);
    input.signal?.removeEventListener('abort', abortFromCaller);
    controller.signal.removeEventListener('abort', rejectExecutionOnAbort);
  }
}

export class ModelOperationVerificationError extends Error {
  constructor(
    public readonly code:
      | 'invalid-request'
      | 'authorization-required'
      | 'target-mismatch'
      | 'target-stale',
    message: string,
  ) {
    super(message);
    this.name = 'ModelOperationVerificationError';
  }
}

function assertAuthorization(
  request: ModelOperationVerificationRequest,
  authorization: ModelOperationVerificationAuthorization,
) {
  if (
    !authorization.acceptsPossibleCost ||
    authorization.requestId !== request.requestId ||
    authorization.targetFingerprint !== request.targetFingerprint ||
    authorization.providerId !== request.providerId ||
    authorization.localModelId !== request.localModelId ||
    authorization.operationProfileId !== request.operationProfileId ||
    authorization.operationTag !== request.operationTag ||
    !Number.isFinite(Date.parse(authorization.approvedAt))
  ) {
    throw new ModelOperationVerificationError(
      'authorization-required',
      '真实 operation 验证需要与当前目标完全匹配的费用授权。',
    );
  }
}

function createTarget(
  provider: ProviderCardState,
  model: ToolModelRecord,
): ModelOperationVerificationTarget {
  return {
    providerId: provider.id,
    providerFingerprint: providerVerificationFingerprint(provider),
    localModelId: model.id,
    remoteModelId: model.remoteModelId,
    operationProfileId: model.operation.profileId,
    operationTag: model.operationTag,
  };
}

function cancellationResult(timedOut: boolean): ModelOperationVerificationExecutionResult {
  return timedOut
    ? {
        status: 'timeout',
        code: 'timeout',
        message: '真实 operation 验证超时；未提升模型验证证据。',
      }
    : {
        status: 'cancelled',
        code: 'cancelled',
        message: '真实 operation 验证已取消；未提升模型验证证据。',
      };
}

function isModelOperationVerificationRequest(
  value: unknown,
): value is ModelOperationVerificationRequest {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<ModelOperationVerificationRequest>;
  return Boolean(
    item.schemaVersion === 1 &&
      typeof item.requestId === 'string' &&
      typeof item.providerId === 'string' &&
      typeof item.providerFingerprint === 'string' &&
      typeof item.localModelId === 'string' &&
      typeof item.remoteModelId === 'string' &&
      typeof item.operationProfileId === 'string' &&
      typeof item.operationTag === 'string' &&
      typeof item.targetFingerprint === 'string' &&
      item.status === 'awaiting_authorization' &&
      typeof item.createdAt === 'string'
  );
}

function defaultRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `operation-verification-${crypto.randomUUID()}`;
  }
  return `operation-verification-${Date.now().toString(36)}`;
}

function fnv1a(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
