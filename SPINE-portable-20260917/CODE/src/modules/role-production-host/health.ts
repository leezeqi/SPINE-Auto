import type { ProductHostMode } from './legacyBoundary.ts';

export type RecoveryState = 'clean' | 'recovered' | 'failed' | 'unavailable';

export function createWorkspaceHealth(input: {
  mode: ProductHostMode;
  legacyJobRecovery: 'completed' | 'failed';
  legacyPackageRecovery: 'completed' | 'failed';
  workspaceRecovery: RecoveryState;
  roleExportRecovery: RecoveryState;
  bundleCurrent: 'current' | 'stale' | 'unavailable';
  taskRunRecovery: RecoveryState;
  roleProductionApiReady: boolean;
  recoveredJobCount: number;
  runtimeInputFailure?: { code: string; recoveryAction: string } | null;
}) {
  const legacyReady = input.legacyJobRecovery === 'completed' && input.legacyPackageRecovery === 'completed';
  const roleProductionReady = input.workspaceRecovery !== 'failed' && input.workspaceRecovery !== 'unavailable'
    && input.roleExportRecovery !== 'failed' && input.roleExportRecovery !== 'unavailable'
    && input.bundleCurrent === 'current'
    && input.taskRunRecovery !== 'failed' && input.taskRunRecovery !== 'unavailable'
    && input.roleProductionApiReady;
  const recoveryReady = input.mode === 'role-production-v3' ? roleProductionReady : legacyReady;
  return {
    schemaVersion: 'workspace-health-1' as const,
    ok: true as const,
    recoveryReady,
    roleProductionReady,
    productMode: input.mode,
    legacyMutationPolicy: input.mode === 'role-production-v3' ? 'read-only' as const : 'compatibility-write' as const,
    recovery: {
      legacyJobs: input.legacyJobRecovery,
      legacyPackages: input.legacyPackageRecovery,
      workspace: input.workspaceRecovery,
      bundleCurrent: input.bundleCurrent,
      taskRuns: input.taskRunRecovery,
      roleExports: input.roleExportRecovery,
    },
    recoveredJobCount: input.recoveredJobCount,
    runtimeInputFailure: input.runtimeInputFailure ?? null,
    providerCredentialConfigured: false as const,
  };
}
