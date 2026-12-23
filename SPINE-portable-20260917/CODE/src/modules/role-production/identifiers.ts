import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type ProductionTaskIdentityScope = {
  projectId: string;
  draftId: string;
  planBasisRevision: string;
  nodeSemanticKey: string;
};

export type TemplatePreparationTaskIdentityScope = {
  templateId: string;
  captureSpecHash: string;
  validationPass: 'screening' | 'A' | 'B';
  algorithmVersion: string;
};

export type RoleProductionTaskIdentityScope =
  | { kind: 'production'; production: ProductionTaskIdentityScope }
  | { kind: 'template-preparation'; templatePreparation: TemplatePreparationTaskIdentityScope };

export function templateProductionProfileEntityId(templateId: string): string {
  return stableId('profile', 'template-production-profile', safeId(templateId));
}

export function templateProductionProfileScopeId(templateId: string): string {
  return stableId('template', 'template-production-scope', safeId(templateId));
}

export function templateAnalysisManifestEntityId(templateId: string): string {
  return stableId('analysis', 'template-analysis-manifest', safeId(templateId));
}

export function candidateManifestEntityId(templateId: string): string {
  return stableId('candidates', 'candidate-manifest', safeId(templateId));
}

export function productionPlanEntityId(draftId: string): string {
  return stableId('production-plan', 'production-plan-entity', safeId(draftId));
}

export function productionPlanBusinessId(planBasisRevision: string): string {
  return stableId('plan', 'production-plan-business', planBasisRevision);
}

export function productionPlanBasisRevision(input: {
  projectId: string;
  draftId: string;
  templateId: string;
  profileRevision: string;
  identityRevision: string | null;
  overlayRevision: string | null;
  workflowMode?: 'automatic' | 'step';
  frameSelectionRevision?: string | null;
  generationBackground?: 'auto' | 'transparent' | 'white' | 'green' | 'blue' | 'red';
  frameInputsHash?: string;
  weaponImageInputsHash?: string;
  requirementInputsHash?: string;
  generationContextHash?: string;
  styleLockRevision?: string | null;
  taskPromptOverridesHash?: string;
}): string {
  const contextual = input.workflowMode !== undefined || input.frameSelectionRevision !== undefined;
  return workspaceHash({ schemaVersion: input.requirementInputsHash !== undefined ? 'production-plan-basis-4' : input.frameInputsHash !== undefined ? 'production-plan-basis-3' : contextual ? 'production-plan-basis-2' : 'production-plan-basis-1', ...input });
}

export function productionTaskId(scope: ProductionTaskIdentityScope): string {
  return stableId('production-node', 'production-node', productionTaskScopeKey(scope));
}

export function productionTaskScopeKey(scope: ProductionTaskIdentityScope): string {
  return workspaceHash({ schemaVersion: 'production-task-scope-1', ...scope });
}

export function templatePreparationTaskScopeKey(scope: TemplatePreparationTaskIdentityScope): string {
  return workspaceHash({ schemaVersion: 'template-preparation-task-scope-1', ...scope });
}

export function roleProductionTaskScopeKey(scope: RoleProductionTaskIdentityScope): string {
  return scope.kind === 'production'
    ? productionTaskScopeKey(scope.production)
    : templatePreparationTaskScopeKey(scope.templatePreparation);
}

export function roleProductionTaskIdempotencyKey(scope: RoleProductionTaskIdentityScope): string {
  return `taskrun:${scope.kind}:${roleProductionTaskScopeKey(scope).slice('sha256-'.length)}`;
}

export function frameCaptureRevisionEntityId(owner: 'template' | 'production', scopeId: string, captureSpecHash: string): string {
  return stableId('frame-capture', 'frame-capture-revision', owner, safeId(scopeId), captureSpecHash);
}

export function frameCaptureValidationEntityId(templateId: string, captureSpecHash: string): string {
  return stableId('frame-validation', 'frame-capture-validation', safeId(templateId), captureSpecHash);
}

export function templateCaptureRunReceiptEntityId(taskRunScopeKey: string): string {
  return stableId('capture-receipt', 'template-capture-run-receipt', taskRunScopeKey);
}

export function frameCaptureIndexEntityId(templateId: string): string {
  return stableId('frame-index', 'frame-capture-index', safeId(templateId));
}

export function profileFrameBindingEntityId(templateId: string, profileRevision: string): string {
  return stableId('profile-frame-binding', 'profile-frame-binding', safeId(templateId), profileRevision);
}

export function projectFrameSelectionEntityId(projectId: string): string {
  return stableId('project-frame-selection', 'project-frame-selection', safeId(projectId));
}

function stableId(prefix: string, ...parts: string[]): string {
  return `${prefix}-${workspaceHash(parts).slice('sha256-'.length, 'sha256-'.length + 40)}`;
}

function safeId(value: string): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 200 || /[\\/\0]/u.test(value)) {
    throw Object.assign(new Error('ROLE_PRODUCTION_ID_INPUT_INVALID'), { code: 'ROLE_PRODUCTION_ID_INPUT_INVALID' });
  }
  return value;
}
