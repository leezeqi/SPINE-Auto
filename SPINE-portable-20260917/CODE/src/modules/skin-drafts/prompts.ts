const PROVIDER_CREDENTIAL_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/u,
  /\bAIza[0-9A-Za-z_-]{20,}\b/u,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
];

export class PromptPersistenceError extends Error {
  readonly code: string;
  constructor(message: string, code: string) { super(message); this.code = code; }
}

export function preservePromptText(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new PromptPersistenceError(`${field} must be a string`, 'draft-prompt-string-required');
  if (PROVIDER_CREDENTIAL_PATTERNS.some((pattern) => pattern.test(value))) {
    throw new PromptPersistenceError(`${field} contains credential-shaped text`, 'draft-provider-credential-rejected');
  }
  return value;
}

export function assertPromptBytesPreserved(before: string, after: string): void {
  if (new TextEncoder().encode(before).length !== new TextEncoder().encode(after).length || before !== after) {
    throw new PromptPersistenceError('prompt text changed during persistence', 'draft-prompt-byte-mismatch');
  }
}
