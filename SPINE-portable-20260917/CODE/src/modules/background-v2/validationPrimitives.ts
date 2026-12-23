export class BackgroundValidationError extends Error {
    readonly code: string;
    readonly path: string;
    constructor(code: string, path: string) { super(`${code} at ${path}`); this.name = 'BackgroundValidationError'; this.code = code; this.path = path; }
}
export function invalid(code: string, path: string): never { throw new BackgroundValidationError(code, path); }
export function object(value: unknown, path: string, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null))
        invalid('BG_OBJECT_INVALID', path);
    const record = value as Record<string, unknown>, allowed = new Set([...required, ...optional]);
    for (const key of required)
        if (!Object.prototype.hasOwnProperty.call(record, key))
            invalid('BG_FIELD_REQUIRED', `${path}.${key}`);
    for (const key of Object.keys(record))
        if (!allowed.has(key))
            invalid('BG_FIELD_UNKNOWN', `${path}.${key}`);
    return record;
}
export function number(value: unknown, path: string, min: number, max: number, step?: number, origin = 0): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
        invalid('BG_NUMBER_RANGE', path);
    if (step !== undefined) {
        const q = (value - origin) / step;
        if (Math.abs(q - Math.round(q)) > 1e-7)
            invalid('BG_NUMBER_STEP', path);
    }
    return value;
}
export function integer(value: unknown, path: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
    const result = number(value, path, min, max);
    if (!Number.isSafeInteger(result))
        invalid('BG_INTEGER_REQUIRED', path);
    return result;
}
export function bool(value: unknown, path: string): boolean { if (typeof value !== 'boolean')
    invalid('BG_BOOLEAN_REQUIRED', path); return value; }
export function text(value: unknown, path: string): string { if (typeof value !== 'string' || !value.trim() || value.includes('\0'))
    invalid('BG_STRING_REQUIRED', path); return value; }
export function enumeration<T extends string>(value: unknown, path: string, allowed: readonly T[]): T { if (typeof value !== 'string' || !allowed.includes(value as T))
    invalid('BG_ENUM_INVALID', path); return value as T; }
export function hash(value: unknown, path: string): string { const result = text(value, path); if (!/^sha256-[a-f0-9]{64}$/.test(result))
    invalid('BG_HASH_INVALID', path); return result; }
export function array(value: unknown, path: string, min = 0, max = Number.MAX_SAFE_INTEGER): unknown[] { if (!Array.isArray(value) || value.length < min || value.length > max)
    invalid('BG_ARRAY_INVALID', path); for (let i = 0; i < value.length; i++)
    if (!Object.prototype.hasOwnProperty.call(value, i))
        invalid('BG_ARRAY_INVALID', `${path}[${i}]`); return value; }
export function rgb(value: unknown, path: string): readonly [
    number,
    number,
    number
] { const a = array(value, path, 3, 3); return a.map((v, i) => integer(v, `${path}[${i}]`, 0, 255)) as [
    number,
    number,
    number
]; }
