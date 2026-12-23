import { compareUnicodeCodePoints } from '../contracts/canonical.ts';

export type GenerationRouteCandidate = { providerId: string; exactRemoteModelId: string; callable: boolean };
export type GenerationRouteDecision = {
  route: 'provider' | 'local-import' | 'offline-test-adapter';
  providerId: string | null;
  exactRemoteModelId: string | null;
  state: 'discovering' | 'callable' | 'local-waiting-input' | 'explicit-test' | 'preserved';
  defaultSelectionTriggersRequest: false;
};

export function resolveDefaultGenerationRoute(input: {
  discovery: 'pending' | 'complete' | 'failed';
  candidates: GenerationRouteCandidate[];
  existing?: { route: GenerationRouteDecision['route']; providerId?: string | null; exactRemoteModelId?: string | null } | null;
  explicitTest?: boolean;
}): GenerationRouteDecision {
  if (input.existing) return decision(input.existing.route, input.existing.providerId ?? null, input.existing.exactRemoteModelId ?? null, 'preserved');
  if (input.explicitTest) return decision('offline-test-adapter', null, null, 'explicit-test');
  if (input.discovery === 'pending') return decision('local-import', null, null, 'discovering');
  const callable = input.discovery === 'complete' ? [...input.candidates].filter((entry) => entry.callable).sort((a, b) => compareUnicodeCodePoints(a.providerId, b.providerId) || compareUnicodeCodePoints(a.exactRemoteModelId, b.exactRemoteModelId))[0] : null;
  return callable ? decision('provider', callable.providerId, callable.exactRemoteModelId, 'callable') : decision('local-import', null, null, 'local-waiting-input');
}

function decision(route: GenerationRouteDecision['route'], providerId: string | null, exactRemoteModelId: string | null, state: GenerationRouteDecision['state']): GenerationRouteDecision {
  if ((route === 'provider') !== Boolean(providerId && exactRemoteModelId)) throw new Error('GENERATION_ROUTE_PROVIDER_BINDING_INVALID');
  return { route, providerId, exactRemoteModelId, state, defaultSelectionTriggersRequest: false };
}
