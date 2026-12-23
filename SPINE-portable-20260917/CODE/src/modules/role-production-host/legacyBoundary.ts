export type ProductHostMode = 'legacy-compat' | 'role-production-v3';
export type LegacyBoundaryDecision = {
  allowed: boolean;
  mode: ProductHostMode;
  legacyReadOnly: boolean;
  errorCode: 'LEGACY_ROLE_PRODUCTION_MUTATION_FORBIDDEN' | null;
};

export function parseProductHostMode(value: string | undefined): ProductHostMode {
  if (value === undefined || value.trim() === '' || value === 'legacy-compat') return 'legacy-compat';
  if (value === 'role-production-v3') return value;
  throw Object.assign(new Error('PRODUCT_HOST_MODE_INVALID'), { code: 'PRODUCT_HOST_MODE_INVALID' });
}

export function evaluateLegacyBoundary(input: { mode: ProductHostMode; method: string; pathname: string }): LegacyBoundaryDecision {
  const method = input.method.toUpperCase();
  const legacyDraftRoute = input.pathname === '/api/drafts' || input.pathname.startsWith('/api/drafts/');
  const blocksMutation = input.mode === 'role-production-v3' && legacyDraftRoute && method !== 'GET' && method !== 'HEAD';
  return {
    allowed: !blocksMutation,
    mode: input.mode,
    legacyReadOnly: input.mode === 'role-production-v3' && legacyDraftRoute,
    errorCode: blocksMutation ? 'LEGACY_ROLE_PRODUCTION_MUTATION_FORBIDDEN' : null,
  };
}
