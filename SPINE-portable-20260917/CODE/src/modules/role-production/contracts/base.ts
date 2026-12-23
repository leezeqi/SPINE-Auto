import { canonicalJson, compareUnicodeCodePoints } from '../../contracts/canonical.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../../contracts/domain.ts';
import {
  arrayOf,
  assertUnique,
  exactKeys,
  fail,
  nullableText,
  record,
  schema,
  stringArray,
  text,
  type JsonRecord,
} from '../../contracts/validation.ts';

export const PROFILE_STATES = ['evidence-only', 'calibrating', 'ready', 'blocked', 'asset-drifted'] as const;
export const DELIVERY_LANES = ['character', 'weapon', 'effect'] as const;
export const REQUIREMENTS = ['expected', 'optional', 'conditional', 'diagnostic-only'] as const;
export const FACT_STATES = ['available', 'failed', 'skipped', 'unknown', 'cancelled'] as const;
export const TASK_STATES = ['planned', 'queued', 'running', 'succeeded', 'failed', 'unknown', 'cancel-requested', 'cancelled', 'skipped'] as const;
export const PRODUCTION_MODES = ['automatic', 'step'] as const;
export const PRODUCTION_STAGES = ['created', 'identity-processing', 'identity-resolved', 'plan-ready', 'producing', 'processing', 'special-processing', 'result-summarizing', 'export-preparable', 'exported', 'paused', 'blocked', 'cancelled'] as const;

export type ProductionStage = typeof PRODUCTION_STAGES[number];
export type Requirement = typeof REQUIREMENTS[number];
export type Artifact = ArtifactPointer;
export type RevisionRef = { entityType: string; entityId: string; revisionId: string; sha256: string };
export type StrategyStep = { strategyId: string; ordinal: number; capability: string; fallbackTo: string | null };

export function versioned(value: unknown, path: string, version: string, fields: readonly string[]): JsonRecord {
  const source = record(value, path);
  schema(source, version, path);
  exactKeys(source, ['schemaVersion', ...fields], path);
  return source;
}

export function nested(value: unknown, path: string, fields: readonly string[]): JsonRecord {
  const source = record(value, path);
  exactKeys(source, fields, path);
  return source;
}

export function sortedStrings(value: unknown, path: string): string[] {
  const parsed = stringArray(value, path);
  assertUnique(parsed, path);
  const sorted = [...parsed].sort(compareUnicodeCodePoints);
  if (canonicalJson(parsed) !== canonicalJson(sorted)) fail('contract-order-invalid', path, 'values must use Unicode code-point order');
  return parsed;
}

export function sortedObjects<T>(values: T[], key: (entry: T) => string, path: string): T[] {
  const keys = values.map(key);
  assertUnique(keys, path);
  const sorted = [...keys].sort(compareUnicodeCodePoints);
  if (canonicalJson(keys) !== canonicalJson(sorted)) fail('contract-order-invalid', path, 'objects must use canonical key order');
  return values;
}

export function parseStrategyChain(value: unknown, path: string): StrategyStep[] {
  const parsed = arrayOf(value, path, (entry, entryPath) => {
    const source = nested(entry, entryPath, ['strategyId', 'ordinal', 'capability', 'fallbackTo']);
    const ordinal = numberInteger(source.ordinal, entryPath + '.ordinal', 0);
    return {
      strategyId: text(source.strategyId, entryPath + '.strategyId'),
      ordinal,
      capability: text(source.capability, entryPath + '.capability'),
      fallbackTo: nullableText(source.fallbackTo, entryPath + '.fallbackTo'),
    };
  });
  assertUnique(parsed.map((entry) => entry.strategyId), path + '.strategyId');
  if (parsed.some((entry, index) => entry.ordinal !== index)) fail('contract-strategy-order-invalid', path, 'ordinals must be zero-based and contiguous');
  for (const entry of parsed) {
    if (entry.fallbackTo !== null && !parsed.some((candidate) => candidate.strategyId === entry.fallbackTo && candidate.ordinal > entry.ordinal)) {
      fail('contract-strategy-fallback-invalid', path, entry.strategyId);
    }
  }
  return parsed;
}

export function parseRevisionRef(value: unknown, path: string): RevisionRef {
  const source = nested(value, path, ['entityType', 'entityId', 'revisionId', 'sha256']);
  return {
    entityType: text(source.entityType, path + '.entityType'),
    entityId: text(source.entityId, path + '.entityId'),
    revisionId: text(source.revisionId, path + '.revisionId'),
    sha256: hashValue(source.sha256, path + '.sha256'),
  };
}

export function revisionRefKey(value: RevisionRef): string {
  return [value.entityType, value.entityId, value.revisionId].join('\0');
}

export function parseCasArtifact(value: unknown, path: string): Artifact {
  const parsed = parseArtifactPointer(value, path);
  if (parsed.artifactRef !== 'cas:' + parsed.sha256) fail('artifact-ref-not-cas', path + '.artifactRef', 'artifact must use workspace CAS reference');
  return parsed;
}

export function hashValue(value: unknown, path: string): string {
  const parsed = text(value, path);
  if (!/^sha256-[a-f0-9]{64}$/u.test(parsed)) fail('contract-hash-invalid', path, 'expected lowercase sha256 hash');
  return parsed;
}

export function numberInteger(value: unknown, path: string, minimum = Number.MIN_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) fail('contract-integer-invalid', path, 'expected safe integer');
  return value;
}

export function finiteNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail('contract-number-invalid', path, 'expected finite number');
  return value;
}
