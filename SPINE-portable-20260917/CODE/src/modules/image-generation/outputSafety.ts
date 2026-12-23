// Shared by live codec, receipts and legacy failure evidence. Never echo bytes.
export function containsCredentialMaterial(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes).toString('latin1');
  return /"(?:apiKey|token|authorization|password|secret|credential)"\s*:/iu.test(text) || /(?:Bearer\s+[A-Za-z0-9._-]{8,}|sk-[A-Za-z0-9_-]{12,})/u.test(text);
}

export function assertSafeReceivedImageBytes(bytes: Uint8Array): void {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > 64 * 1024 * 1024) throw Object.assign(new Error('IMAGE_OUTPUT_SIZE_INVALID'), { code: 'IMAGE_OUTPUT_SIZE_INVALID' });
  if (containsCredentialMaterial(bytes)) throw Object.assign(new Error('IMAGE_OUTPUT_SENSITIVE_CONTENT'), { code: 'IMAGE_OUTPUT_SENSITIVE_CONTENT' });
}
