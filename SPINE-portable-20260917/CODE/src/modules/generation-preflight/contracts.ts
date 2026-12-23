import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { arrayOf, bool, enumeration, exactKeys, hash, integer, record, schema, text } from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type GenerationCapabilitySnapshot = {
  operations: Array<'text-to-image' | 'image-edit'>;
  maxReferenceCount: number | null;
  supportsMask: boolean | null;
  supportsAlpha: boolean | null;
  supportedSizes: Array<'1024x1024' | '1536x1024' | '1024x1536'> | null;
  supportedOutputFormats: Array<'png'> | null;
  maxBatchCount: number | null;
};

type ProviderSelectionSnapshotV1 = {
  schemaVersion: 'provider-selection-snapshot-1';
  selectionId: string;
  selectionRevision: string;
  requestMode: 'offline' | 'mock' | 'live';
  providerId: string;
  modelId: string;
  remoteModelId: string;
  operationProfileId: string;
  configRevision: number;
  adapterStatus: 'implemented' | 'unsupported';
  capabilities: GenerationCapabilitySnapshot;
  pricing: { pricePerRequestMicros: number | null; currency: string | null; pricingRevision: string | null };
};

export type ProviderSelectionSnapshotV2 = {
  schemaVersion: 'provider-selection-snapshot-2';
  selectionId: string;
  selectionRevision: string;
  requestMode: 'offline' | 'mock' | 'live';
  providerId: string;
  providerProfileId: string;
  providerConfigRevision: number;
  exactRemoteModelId: string;
  bindingId: string;
  manifestRevision: string;
  operation: 'text-to-image' | 'image-edit';
  requestCodecId: string;
  resultCodecId: string;
  capabilityRevision: string;
  adapterStatus: 'implemented' | 'unsupported';
  capabilities: GenerationCapabilitySnapshot;
  pricing: { pricePerRequestMicros: number | null; currency: string | null; pricingRevision: string | null };
};

export type ProviderSelectionSnapshot = ProviderSelectionSnapshotV1 | ProviderSelectionSnapshotV2;

export type GenerationPreflightRecord = {
  schemaVersion: 'generation-preflight-record-1';
  preflightId: string;
  preflightRevision: string;
  draftId: string;
  planRevision: string;
  selectionRevision: string | null;
  taskChecks: Array<{ taskId: string; decision: 'accepted' | 'rejected' | 'skipped' | 'local-import'; requestCount: number; reasonCodes: string[] }>;
  summary: {
    plannedTasks: number;
    skippedTasks: number;
    localTasks: number;
    localImportTasks: number;
    providerTasks: number;
    acceptedProviderTasks: number;
    rejectedProviderTasks: number;
    maxRequestCount: number;
    estimatedCostMicros: number | null;
    currency: string | null;
    costStatus: 'exact' | 'unknown' | 'not-applicable';
    costUnknownReasons: string[];
  };
  executionBoundary: { requestMode: 'offline' | 'mock' | 'live' | 'unavailable'; canAutoStart: boolean; requiresUserStart: boolean; liveRequestAuthorized: false };
  status: 'ready' | 'blocked';
};

export type FeeBatch = {
  schemaVersion: 'fee-batch-1';
  batchId: string;
  batchRevision: string;
  draftId: string;
  planRevision: string;
  preflightRevision: string;
  selectionRevision: string;
  requestMode: 'offline' | 'mock' | 'live';
  taskIds: string[];
  maxRequestCount: number;
  estimatedCostMicros: number | null;
  budgetLimitMicros: number | null;
  currency: string | null;
  approval: { status: 'not-required' | 'pending' | 'granted'; userActionId: string | null };
};

export function parseProviderSelectionSnapshot(value: unknown, path = '$'): ProviderSelectionSnapshot {
  const candidate = record(value, path);
  if (candidate.schemaVersion === 'provider-selection-snapshot-2') {
    exactKeys(candidate, ['schemaVersion','selectionId','selectionRevision','requestMode','providerId','providerProfileId','providerConfigRevision','exactRemoteModelId','bindingId','manifestRevision','operation','requestCodecId','resultCodecId','capabilityRevision','adapterStatus','capabilities','pricing'], path);
    const capabilities = parseCapabilities(candidate.capabilities, `${path}.capabilities`);
    const pricing = parsePricing(candidate.pricing, `${path}.pricing`);
    const capabilityRevision = hash(candidate.capabilityRevision, `${path}.capabilityRevision`);
    if (capabilityRevision !== workspaceHash(capabilities)) throw preflightError('PROVIDER_CAPABILITY_REVISION_INVALID');
    const parsed: ProviderSelectionSnapshotV2 = {
      schemaVersion: 'provider-selection-snapshot-2',
      selectionId: text(candidate.selectionId, `${path}.selectionId`),
      selectionRevision: hash(candidate.selectionRevision, `${path}.selectionRevision`),
      requestMode: enumeration(candidate.requestMode, ['offline','mock','live'] as const, `${path}.requestMode`),
      providerId: text(candidate.providerId, `${path}.providerId`),
      providerProfileId: text(candidate.providerProfileId, `${path}.providerProfileId`),
      providerConfigRevision: integer(candidate.providerConfigRevision, `${path}.providerConfigRevision`, 0),
      exactRemoteModelId: text(candidate.exactRemoteModelId, `${path}.exactRemoteModelId`),
      bindingId: text(candidate.bindingId, `${path}.bindingId`),
      manifestRevision: text(candidate.manifestRevision, `${path}.manifestRevision`),
      operation: enumeration(candidate.operation, ['text-to-image','image-edit'] as const, `${path}.operation`),
      requestCodecId: text(candidate.requestCodecId, `${path}.requestCodecId`),
      resultCodecId: text(candidate.resultCodecId, `${path}.resultCodecId`),
      capabilityRevision,
      adapterStatus: enumeration(candidate.adapterStatus, ['implemented','unsupported'] as const, `${path}.adapterStatus`),
      capabilities,
      pricing,
    };
    verifyRevision(parsed, 'selectionRevision', 'PROVIDER_SELECTION_REVISION_INVALID');
    return parsed;
  }
  const source = record(value, path); schema(source, 'provider-selection-snapshot-1', path); exactKeys(source, ['schemaVersion','selectionId','selectionRevision','requestMode','providerId','modelId','remoteModelId','operationProfileId','configRevision','adapterStatus','capabilities','pricing'], path);
  const capabilities = parseCapabilities(source.capabilities, `${path}.capabilities`); const pricing = parsePricing(source.pricing, `${path}.pricing`);
  const parsed: ProviderSelectionSnapshotV1 = { schemaVersion: 'provider-selection-snapshot-1', selectionId: text(source.selectionId, `${path}.selectionId`), selectionRevision: hash(source.selectionRevision, `${path}.selectionRevision`), requestMode: enumeration(source.requestMode, ['offline','mock','live'] as const, `${path}.requestMode`), providerId: text(source.providerId, `${path}.providerId`), modelId: text(source.modelId, `${path}.modelId`), remoteModelId: text(source.remoteModelId, `${path}.remoteModelId`), operationProfileId: text(source.operationProfileId, `${path}.operationProfileId`), configRevision: integer(source.configRevision, `${path}.configRevision`, 0), adapterStatus: enumeration(source.adapterStatus, ['implemented','unsupported'] as const, `${path}.adapterStatus`), capabilities, pricing };
  verifyRevision(parsed, 'selectionRevision', 'PROVIDER_SELECTION_REVISION_INVALID'); return parsed;
}

export function parseGenerationPreflightRecord(value: unknown, path = '$'): GenerationPreflightRecord {
  const source = record(value, path); schema(source, 'generation-preflight-record-1', path); exactKeys(source, ['schemaVersion','preflightId','preflightRevision','draftId','planRevision','selectionRevision','taskChecks','summary','executionBoundary','status'], path);
  const taskChecks = arrayOf(source.taskChecks, `${path}.taskChecks`, (entry, entryPath) => { const item = record(entry, entryPath); exactKeys(item, ['taskId','decision','requestCount','reasonCodes'], entryPath); return { taskId: text(item.taskId, `${entryPath}.taskId`), decision: enumeration(item.decision, ['accepted','rejected','skipped','local-import'] as const, `${entryPath}.decision`), requestCount: integer(item.requestCount, `${entryPath}.requestCount`, 0), reasonCodes: sortedStrings(item.reasonCodes, `${entryPath}.reasonCodes`) }; }); assertSortedUnique(taskChecks.map((entry) => entry.taskId), 'PROVIDER_PREFLIGHT_TASK_ORDER_INVALID');
  const summary = record(source.summary, `${path}.summary`); exactKeys(summary, ['plannedTasks','skippedTasks','localTasks','localImportTasks','providerTasks','acceptedProviderTasks','rejectedProviderTasks','maxRequestCount','estimatedCostMicros','currency','costStatus','costUnknownReasons'], `${path}.summary`); const estimatedCostMicros = nullableInteger(summary.estimatedCostMicros, `${path}.summary.estimatedCostMicros`); const currency = summary.currency === null ? null : text(summary.currency, `${path}.summary.currency`); const costStatus = enumeration(summary.costStatus, ['exact','unknown','not-applicable'] as const, `${path}.summary.costStatus`); if ((costStatus === 'exact') !== (estimatedCostMicros !== null && currency !== null) || (costStatus !== 'exact' && (estimatedCostMicros !== null || currency !== null))) throw preflightError('PROVIDER_PREFLIGHT_COST_FIELDS_INVALID');
  const boundary = record(source.executionBoundary, `${path}.executionBoundary`); exactKeys(boundary, ['requestMode','canAutoStart','requiresUserStart','liveRequestAuthorized'], `${path}.executionBoundary`); if (boundary.liveRequestAuthorized !== false) throw preflightError('PROVIDER_PREFLIGHT_LIVE_AUTH_INVALID');
  const parsed: GenerationPreflightRecord = { schemaVersion: 'generation-preflight-record-1', preflightId: text(source.preflightId, `${path}.preflightId`), preflightRevision: hash(source.preflightRevision, `${path}.preflightRevision`), draftId: text(source.draftId, `${path}.draftId`), planRevision: hash(source.planRevision, `${path}.planRevision`), selectionRevision: source.selectionRevision === null ? null : hash(source.selectionRevision, `${path}.selectionRevision`), taskChecks, summary: { plannedTasks: count(summary.plannedTasks, `${path}.summary.plannedTasks`), skippedTasks: count(summary.skippedTasks, `${path}.summary.skippedTasks`), localTasks: count(summary.localTasks, `${path}.summary.localTasks`), localImportTasks: count(summary.localImportTasks, `${path}.summary.localImportTasks`), providerTasks: count(summary.providerTasks, `${path}.summary.providerTasks`), acceptedProviderTasks: count(summary.acceptedProviderTasks, `${path}.summary.acceptedProviderTasks`), rejectedProviderTasks: count(summary.rejectedProviderTasks, `${path}.summary.rejectedProviderTasks`), maxRequestCount: count(summary.maxRequestCount, `${path}.summary.maxRequestCount`), estimatedCostMicros, currency, costStatus, costUnknownReasons: sortedStrings(summary.costUnknownReasons, `${path}.summary.costUnknownReasons`) }, executionBoundary: { requestMode: enumeration(boundary.requestMode, ['offline','mock','live','unavailable'] as const, `${path}.executionBoundary.requestMode`), canAutoStart: bool(boundary.canAutoStart, `${path}.executionBoundary.canAutoStart`), requiresUserStart: bool(boundary.requiresUserStart, `${path}.executionBoundary.requiresUserStart`), liveRequestAuthorized: false }, status: enumeration(source.status, ['ready','blocked'] as const, `${path}.status`) };
  verifyPreflightCounts(parsed); verifyRevision(parsed, 'preflightRevision', 'PROVIDER_PREFLIGHT_REVISION_INVALID'); return parsed;
}

export function parseFeeBatch(value: unknown, path = '$'): FeeBatch {
  const source = record(value, path); schema(source, 'fee-batch-1', path); exactKeys(source, ['schemaVersion','batchId','batchRevision','draftId','planRevision','preflightRevision','selectionRevision','requestMode','taskIds','maxRequestCount','estimatedCostMicros','budgetLimitMicros','currency','approval'], path); const approval = record(source.approval, `${path}.approval`); exactKeys(approval, ['status','userActionId'], `${path}.approval`);
  const taskIds = sortedStrings(source.taskIds, `${path}.taskIds`); const requestMode = enumeration(source.requestMode, ['offline','mock','live'] as const, `${path}.requestMode`); const status = enumeration(approval.status, ['not-required','pending','granted'] as const, `${path}.approval.status`); const userActionId = approval.userActionId === null ? null : text(approval.userActionId, `${path}.approval.userActionId`); if ((requestMode === 'live' && status === 'not-required') || (requestMode !== 'live' && status !== 'not-required') || (status === 'granted') !== (userActionId !== null)) throw preflightError('PROVIDER_FEE_AUTHORIZATION_INVALID');
  const estimatedCostMicros = nullableInteger(source.estimatedCostMicros, `${path}.estimatedCostMicros`); const budgetLimitMicros = nullableInteger(source.budgetLimitMicros, `${path}.budgetLimitMicros`); const currency = source.currency === null ? null : text(source.currency, `${path}.currency`); if ((estimatedCostMicros === null) !== (currency === null)) throw preflightError('PROVIDER_FEE_COST_FIELDS_INVALID');
  const parsed: FeeBatch = { schemaVersion: 'fee-batch-1', batchId: text(source.batchId, `${path}.batchId`), batchRevision: hash(source.batchRevision, `${path}.batchRevision`), draftId: text(source.draftId, `${path}.draftId`), planRevision: hash(source.planRevision, `${path}.planRevision`), preflightRevision: hash(source.preflightRevision, `${path}.preflightRevision`), selectionRevision: hash(source.selectionRevision, `${path}.selectionRevision`), requestMode, taskIds, maxRequestCount: count(source.maxRequestCount, `${path}.maxRequestCount`), estimatedCostMicros, budgetLimitMicros, currency, approval: { status, userActionId } };
  verifyRevision(parsed, 'batchRevision', 'PROVIDER_FEE_BATCH_REVISION_INVALID'); return parsed;
}

export function withRevision<T extends object, K extends string>(core: T, key: K): T & Record<K, string> { return { ...core, [key]: workspaceHash(core) } as T & Record<K, string>; }
function parseCapabilities(value: unknown, path: string): GenerationCapabilitySnapshot { const source = record(value, path); exactKeys(source, ['operations','maxReferenceCount','supportsMask','supportsAlpha','supportedSizes','supportedOutputFormats','maxBatchCount'], path); return { operations: sortedEnums(source.operations, ['text-to-image','image-edit'] as const, `${path}.operations`), maxReferenceCount: nullableInteger(source.maxReferenceCount, `${path}.maxReferenceCount`), supportsMask: nullableBoolean(source.supportsMask, `${path}.supportsMask`), supportsAlpha: nullableBoolean(source.supportsAlpha, `${path}.supportsAlpha`), supportedSizes: source.supportedSizes === null ? null : sortedEnums(source.supportedSizes, ['1024x1024','1536x1024','1024x1536'] as const, `${path}.supportedSizes`), supportedOutputFormats: source.supportedOutputFormats === null ? null : sortedEnums(source.supportedOutputFormats, ['png'] as const, `${path}.supportedOutputFormats`), maxBatchCount: nullableInteger(source.maxBatchCount, `${path}.maxBatchCount`) }; }
function parsePricing(value: unknown, path: string) { const pricing = record(value, path); exactKeys(pricing, ['pricePerRequestMicros','currency','pricingRevision'], path); const price = nullableInteger(pricing.pricePerRequestMicros, `${path}.pricePerRequestMicros`); const currency = pricing.currency === null ? null : text(pricing.currency, `${path}.currency`); const pricingRevision = pricing.pricingRevision === null ? null : hash(pricing.pricingRevision, `${path}.pricingRevision`); if ((price === null) !== (currency === null) || (price === null) !== (pricingRevision === null)) throw preflightError('PROVIDER_PRICING_FIELDS_INVALID'); return { pricePerRequestMicros: price, currency, pricingRevision }; }
function verifyPreflightCounts(value: GenerationPreflightRecord) { const decisions = (name: GenerationPreflightRecord['taskChecks'][number]['decision']) => value.taskChecks.filter((entry) => entry.decision === name).length; const providerChecks=value.taskChecks.filter((entry)=>entry.requestCount>0); const acceptedProvider=providerChecks.filter((entry)=>entry.decision==='accepted'); const rejectedProvider=providerChecks.filter((entry)=>entry.decision==='rejected'); const localAccepted=value.taskChecks.filter((entry)=>entry.decision==='accepted'&&entry.requestCount===0); if (value.taskChecks.some((entry)=>(['skipped','local-import'].includes(entry.decision)&&entry.requestCount!==0)||(entry.decision==='rejected'&&entry.requestCount===0)) || value.summary.skippedTasks !== decisions('skipped') || value.summary.localImportTasks !== decisions('local-import') || value.summary.localTasks!==localAccepted.length || value.summary.providerTasks!==providerChecks.length || value.summary.acceptedProviderTasks !== acceptedProvider.length || value.summary.rejectedProviderTasks !== rejectedProvider.length || value.summary.maxRequestCount!==acceptedProvider.reduce((sum,entry)=>sum+entry.requestCount,0) || value.summary.plannedTasks + value.summary.skippedTasks !== value.taskChecks.length) throw preflightError('PROVIDER_PREFLIGHT_SUMMARY_INVALID'); }
function verifyRevision<T extends object>(value: T, key: keyof T, code: string) { const { [key]: revision, ...core } = value; if (revision !== workspaceHash(core)) throw preflightError(code); }
function nullableInteger(value: unknown, path: string) { return value === null ? null : integer(value, path, 0); }
function nullableBoolean(value: unknown, path: string) { return value === null ? null : bool(value, path); }
function count(value: unknown, path: string) { return integer(value, path, 0); }
function sortedStrings(value: unknown, path: string) { const values = arrayOf(value, path, (entry, entryPath) => text(entry, entryPath)); assertSortedUnique(values, 'PROVIDER_ARRAY_ORDER_INVALID'); return values; }
function sortedEnums<const T extends readonly string[]>(value: unknown, allowed: T, path: string): T[number][] { const values = arrayOf(value, path, (entry, entryPath) => enumeration(entry, allowed, entryPath)); assertSortedUnique(values, 'PROVIDER_ARRAY_ORDER_INVALID'); return values; }
function assertSortedUnique(values: string[], code: string) { const sorted = [...values].sort(compareUnicodeCodePoints); if (new Set(values).size !== values.length || canonicalJson(values) !== canonicalJson(sorted)) throw preflightError(code); }
export function preflightError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
