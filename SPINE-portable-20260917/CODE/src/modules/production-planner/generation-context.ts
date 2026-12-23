import { enumeration, exactKeys, hash, record } from '../contracts/validation.ts';

export type PlanGenerationContext = { execution: 'provider' | 'local-import' | 'offline-test-adapter'; providerSelectionRevision: string | null };

export function parsePlanGenerationContext(value: unknown, path = '$'): PlanGenerationContext {
  const source = record(value, path); exactKeys(source, ['execution', 'providerSelectionRevision'], path);
  const parsed = { execution: enumeration(source.execution, ['provider', 'local-import', 'offline-test-adapter'] as const, `${path}.execution`), providerSelectionRevision: source.providerSelectionRevision === null ? null : hash(source.providerSelectionRevision, `${path}.providerSelectionRevision`) };
  if (parsed.execution !== 'provider' && parsed.providerSelectionRevision !== null) throw new Error('PLAN_LOCAL_PROVIDER_PIN_INVALID');
  return parsed;
}
