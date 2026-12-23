export type JsonRecord = Record<string, unknown>;

export class ContractError extends Error {
  readonly code: string;
  readonly path: string;

  constructor(code: string, path: string, message: string) {
    super(`${code} at ${path}: ${message}`);
    this.name = 'ContractError';
    this.code = code;
    this.path = path;
  }
}

export function record(value: unknown, path: string): JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('contract-object-required', path, 'expected object');
  return value as JsonRecord;
}

export function exactKeys(value: JsonRecord, keys: readonly string[], path: string) {
  const expected = new Set(keys);
  for (const key of keys) if (!(key in value)) fail('contract-field-required', `${path}.${key}`, 'missing required field');
  for (const key of Object.keys(value)) if (!expected.has(key)) fail('contract-field-unknown', `${path}.${key}`, 'unknown field');
}

export function text(value: unknown, path: string, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.length)) fail('contract-string-invalid', path, 'expected string');
  return value;
}
export function nullableText(value: unknown, path: string): string | null {
  return value === null ? null : text(value, path, true);
}
export function bool(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail('contract-boolean-invalid', path, 'expected boolean');
  return value;
}
export function finite(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail('contract-number-invalid', path, 'expected finite number');
  return value;
}
export function integer(value: unknown, path: string, minimum = Number.MIN_SAFE_INTEGER): number {
  const parsed = finite(value, path);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) fail('contract-integer-invalid', path, `expected integer >= ${minimum}`);
  return parsed;
}
export function nullableInteger(value: unknown, path: string): number | null {
  return value === null ? null : integer(value, path);
}
export function enumeration<const T extends readonly string[]>(value: unknown, allowed: T, path: string): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) fail('contract-enum-invalid', path, `expected one of ${allowed.join(',')}`);
  return value as T[number];
}
export function arrayOf<T>(value: unknown, path: string, parser: (entry: unknown, entryPath: string) => T): T[] {
  if (!Array.isArray(value)) fail('contract-array-invalid', path, 'expected array');
  return value.map((entry, index) => parser(entry, `${path}[${index}]`));
}
export function stringArray(value: unknown, path: string): string[] {
  return arrayOf(value, path, (entry, entryPath) => text(entry, entryPath, true));
}
export function recordOf<T>(value: unknown, path: string, parser: (entry: unknown, entryPath: string) => T): Record<string, T> {
  const source = record(value, path);
  return Object.fromEntries(Object.entries(source).map(([key, entry]) => [key, parser(entry, `${path}.${key}`)]));
}
export function hash(value: unknown, path: string): string {
  const parsed = text(value, path);
  if (!/^sha256-[a-f0-9]{64}$/.test(parsed)) fail('contract-hash-invalid', path, 'expected lowercase sha256 hash');
  return parsed;
}
export function isoUtc(value: unknown, path: string): string {
  const parsed = text(value, path);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(parsed) || Number.isNaN(Date.parse(parsed))) {
    fail('contract-time-invalid', path, 'expected UTC ISO 8601 timestamp');
  }
  return parsed;
}
export function uuidV4(value: unknown, path: string): string {
  const parsed = text(value, path);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed)) fail('contract-id-invalid', path, 'expected UUID v4');
  return parsed.toLowerCase();
}
export function uuidOrHash(value: unknown, path: string): string {
  const parsed = text(value, path);
  if (!/^sha256-[a-f0-9]{64}$/.test(parsed) && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed)) {
    fail('contract-id-invalid', path, 'expected UUID v4 or stable sha256 ID');
  }
  return parsed.toLowerCase();
}
export function schema(value: JsonRecord, expected: string, path: string) {
  if (typeof value.schemaVersion !== 'string') fail('contract-schema-required', `${path}.schemaVersion`, 'missing schema version');
  if (value.schemaVersion !== expected) fail('contract-schema-unknown', `${path}.schemaVersion`, `unsupported schema ${value.schemaVersion}`);
}
export function nullable<T>(value: unknown, path: string, parser: (entry: unknown, entryPath: string) => T): T | null {
  return value === null ? null : parser(value, path);
}
export function assertUnique(values: readonly string[], path: string) {
  if (new Set(values).size !== values.length) fail('contract-duplicate-id', path, 'values must be unique');
}
export function fail(code: string, path: string, message: string): never {
  throw new ContractError(code, path, message);
}

