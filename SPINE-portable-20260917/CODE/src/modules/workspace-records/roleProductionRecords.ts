import { assertNoCredentialMaterial, WorkspaceContractError, type WorkspaceOwner, type WorkspaceRecordV2 } from '../workspace-kernel/contracts.ts';
import { type WorkspaceCommitInput, type WorkspaceCommitResult, type WorkspaceCrashPoint, type WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import {
  parseCharacterIdentityMaster,
  parseComponentRevision,
  parseDeliveryComponent,
  parseDeliveryScopeOverlay,
  parseExportSnapshot,
  parseFramePreset,
  parseFrameTask,
  parseProductionDraft,
  parseProductionTask,
  parseRegistrationEvidence,
  parseRoleProductionErrorRecord,
  parseTechnicalCheckResult,
  parseTemplateProductionProfile,
} from '../role-production/contracts/index.ts';
import { parseIdentitySpec } from '../identity/contracts.ts';
import { parseProductionPlan } from '../production-planner/contracts.ts';
import { parseFeeBatch, parseGenerationPreflightRecord, parseProviderSelectionSnapshot } from '../generation-preflight/contracts.ts';
import { parseImageExecutionRequest, parseImageOutputReceipt, parseImageTaskResult, parseProductionImage } from '../image-generation/contracts.ts';
import { parseArtifactRetirementPlan, parseArtifactRetirementReceipt, parseImageCleanupPlan, parseImageLifecycleRevision } from '../image-generation/imageLifecycle.ts';
import { parseNormalizedProductionImage } from '../image-processing/normalizedProductionImage.ts';
import { parseVerifiedMaskRevision as parseMaskRevision } from '../background-removal/contracts.ts';
import { parseComponentDetectionRevision } from '../component-detection/contracts.ts';
import { parseSpatialRegistrationRevision } from '../spatial-registration/contracts.ts';
import { parseComponentMaskRevision, parseManualMaskEditDraft } from '../component-segmentation/contracts.ts';
import { parseComponentCropRevision } from '../component-crop/contracts.ts';
import { parseComponentCoverageRevision, parsePublishedComponentRevision } from '../component-revisions/contracts.ts';
import { parseSpecialPartRevision } from '../special-part-production/contracts.ts';
import { parseSpecialAssetArtifactRevision } from '../special-part-production/artifact.ts';
import { parseWeaponRevision, parseWeaponSegmentRevision } from '../weapon-production/contracts.ts';
import { parseWeaponDecisionRevision } from '../weapon-production/decision.ts';
import { parseEffectRevision } from '../effect-production/contracts.ts';
import { parseResultSummaryRevision } from '../result-summary/contracts.ts';
import { parseRoleProductionExportRecord, parseRoleProductionExportSnapshot } from '../role-production-export/contracts.ts';
import { parseFrameCaptureIndexV1, parseFrameCaptureValidationRevisionV1, parseProfileFrameBindingRevisionV1, parseProjectFrameCaptureRevisionV2, parseProjectFrameSelectionRevisionV1, parseTemplateCaptureRunReceiptV1, parseTemplateFrameCaptureRevisionV2 } from '../frame-capture/persistenceContracts.ts';
import { parseTemplateAnalysisManifestV1 } from '../template-profiles/analysisManifest.ts';
import { parseCandidateManifestV1 } from '../template-profiles/candidateManifest.ts';
import { parseBundleInstallReceipt, parseRuntimeProfileBundle, parseRuntimeProfileBundleCurrentPin } from '../runtime-profile-bundle/contracts.ts';
import { parseProductionTaskResultEvidenceV1 } from '../jobs/taskResultEvidenceContracts.ts';
import { parseProjectMetadataV1 } from '../project-metadata/contracts.ts';
import { parseComponentViewRequirement } from '../role-production/contracts/component-view-requirement.ts';
import { parseComponentStructureIdentity } from '../role-production/contracts/component-structure.ts';
import { parseGenerationFrameReferences } from '../frame-capture/generationReferences.ts';
import { parseComponentRequirementSelection } from '../component-revisions/requirement-selection-contracts.ts';
import { parseStyleLock } from '../style-lock/contracts.ts';
import { parseRepairPlan } from '../repair-plan/contracts.ts';
import { parseComponentDiagnosticRevision } from '../result-diagnostics/contracts.ts';
import { parseProjectFrameVisibilityEvidence } from '../frame-capture/visibilityEvidenceContracts.ts';
import { parseProjectFrameCatalog } from '../frame-coverage/projectFrames.ts';

type Parser = (value: unknown) => object;
type RegistryEntry = { owner: WorkspaceOwner; schemaVersion: string; parser: Parser };

export const ROLE_PRODUCTION_ENTITY_REGISTRY: Readonly<Record<string, RegistryEntry>> = Object.freeze({
  RuntimeProfileBundle: entry('template', 'runtime-profile-bundle-1', parseRuntimeProfileBundle),
  BundleInstallReceipt: entry('template', 'bundle-install-receipt-1', parseBundleInstallReceipt),
  RuntimeProfileBundleCurrentPin: entry('template', 'runtime-profile-bundle-current-1', parseRuntimeProfileBundleCurrentPin),
  TemplateProductionProfile: entry('template', 'template-production-profile-2', parseTemplateProductionProfile),
  TemplateAnalysisManifest: entry('template', 'template-analysis-manifest-1', parseTemplateAnalysisManifestV1),
  CandidateManifest: entry('template', 'candidate-manifest-1', parseCandidateManifestV1),
  DeliveryComponent: entry('template', 'delivery-component-1', parseDeliveryComponent),
  ComponentViewRequirement: entry('template', 'component-view-requirement-1', parseComponentViewRequirement),
  ComponentStructureIdentity: entry('template', 'component-structure-identity-1', parseComponentStructureIdentity),
  GenerationFrameReferences: entry('production', 'generation-frame-references-1', parseGenerationFrameReferences),
  ComponentRequirementSelection: entry('production', 'component-requirement-selection-1', parseComponentRequirementSelection),
  StyleLock: entry('production', 'style-lock-1', parseStyleLock),
  RepairPlan: entry('production', 'repair-plan-1', parseRepairPlan),
  ComponentDiagnosticRevision: entry('production', 'component-diagnostic-revision-1', parseComponentDiagnosticRevision),
  FramePreset: entry('template', 'frame-preset-2', parseFramePreset),
  TemplateFrameCaptureRevision: entry('template', 'frame-capture-revision-2', parseTemplateFrameCaptureRevisionV2),
  ProjectFrameCaptureRevision: entry('production', 'frame-capture-revision-2', parseProjectFrameCaptureRevisionV2),
  ProjectFrameVisibilityEvidence: entry('production', 'project-frame-visibility-evidence-1', parseProjectFrameVisibilityEvidence),
  ProjectFrameCatalog: entry('production', 'project-frame-catalog-1', parseProjectFrameCatalog),
  TemplateCaptureRunReceipt: entry('template', 'template-capture-run-receipt-1', parseTemplateCaptureRunReceiptV1),
  FrameCaptureValidationRevision: entry('template', 'frame-capture-validation-revision-1', parseFrameCaptureValidationRevisionV1),
  FrameCaptureIndex: entry('template', 'frame-capture-index-1', parseFrameCaptureIndexV1),
  ProfileFrameBindingRevision: entry('template', 'profile-frame-binding-revision-1', parseProfileFrameBindingRevisionV1),
  ProjectFrameSelectionRevision: entry('production', 'project-frame-selection-revision-2', parseProjectFrameSelectionRevisionV1),
  ProductionDraft: entry('production', 'production-draft-1', parseProductionDraft),
  ProjectMetadata: entry('production', 'project-metadata-1', parseProjectMetadataV1),
  IdentitySpec: entry('production', 'identity-spec-1', parseIdentitySpec),
  ProductionPlan: entry('production', 'production-plan-4', parseProductionPlan),
  ProviderSelectionSnapshot: entry('production', 'provider-selection-snapshot-2', parseProviderSelectionSnapshot),
  GenerationPreflightRecord: entry('production', 'generation-preflight-record-1', parseGenerationPreflightRecord),
  FeeBatch: entry('production', 'fee-batch-1', parseFeeBatch),
  ImageExecutionRequest: entry('production', 'image-execution-request-1', parseImageExecutionRequest),
  ImageOutputReceipt: entry('production', 'image-output-receipt-1', parseImageOutputReceipt),
  ImageLifecycleRevision: entry('production', 'image-lifecycle-revision-1', parseImageLifecycleRevision),
  ImageCleanupPlan: entry('production', 'image-cleanup-plan-1', parseImageCleanupPlan),
  ArtifactRetirementPlan: entry('production', 'artifact-retirement-plan-1', parseArtifactRetirementPlan),
  ArtifactRetirementReceipt: entry('production', 'artifact-retirement-receipt-1', parseArtifactRetirementReceipt),
  ImageTaskResult: entry('production', 'image-task-result-2', parseImageTaskResult),
  ProductionImage: entry('production', 'production-image-1', parseProductionImage),
  NormalizedProductionImage: entry('production', 'normalized-production-image-1', parseNormalizedProductionImage),
  MaskRevision: entry('production', 'background-mask-revision-1', parseMaskRevision),
  ComponentDetectionRevision: entry('production', 'component-detection-revision-1', parseComponentDetectionRevision),
  SpatialRegistrationRevision: entry('production', 'spatial-registration-revision-1', parseSpatialRegistrationRevision),
  ManualMaskEditDraft: entry('production', 'manual-mask-edit-draft-1', parseManualMaskEditDraft),
  ComponentMaskRevision: entry('production', 'component-mask-revision-3', parseComponentMaskRevision),
  ComponentCropRevision: entry('production', 'component-crop-revision-1', parseComponentCropRevision),
  PublishedComponentRevision: entry('production', 'published-component-revision-1', parsePublishedComponentRevision),
  ComponentCoverageRevision: entry('production', 'component-coverage-revision-1', parseComponentCoverageRevision),
  SpecialPartRevision: entry('production', 'special-part-revision-1', parseSpecialPartRevision),
  SpecialAssetArtifactRevision: entry('production', 'special-asset-artifact-revision-1', parseSpecialAssetArtifactRevision),
  WeaponSegmentRevision: entry('production', 'weapon-segment-revision-1', parseWeaponSegmentRevision),
  WeaponRevision: entry('production', 'weapon-revision-1', parseWeaponRevision),
  WeaponDecisionRevision: entry('production', 'weapon-decision-revision-1', parseWeaponDecisionRevision),
  EffectRevision: entry('production', 'effect-revision-1', parseEffectRevision),
  ResultSummaryRevision: entry('production', 'result-summary-revision-1', parseResultSummaryRevision),
  RoleProductionExportSnapshot: entry('delivery', 'role-production-export-snapshot-1', parseRoleProductionExportSnapshot),
  RoleProductionExportRecord: entry('delivery', 'role-production-export-record-2', parseRoleProductionExportRecord),
  CharacterIdentityMaster: entry('production', 'character-identity-master-1', parseCharacterIdentityMaster),
  DeliveryScopeOverlay: entry('production', 'delivery-scope-overlay-1', parseDeliveryScopeOverlay),
  RegistrationEvidence: entry('production', 'registration-evidence-1', parseRegistrationEvidence),
  ComponentRevision: entry('production', 'component-revision-v3-3', parseComponentRevision),
  TechnicalCheckResult: entry('production', 'technical-check-result-1', parseTechnicalCheckResult),
  RoleProductionErrorRecord: entry('production', 'role-production-error-1', parseRoleProductionErrorRecord),
  ProductionTask: entry('execution', 'production-task-2', parseProductionTask),
  ProductionTaskResultEvidence: entry('production', 'production-result-evidence-1', parseProductionTaskResultEvidenceV1),
  FrameTask: entry('execution', 'production-task-2', parseFrameTask),
  ExportSnapshot: entry('delivery', 'export-snapshot-1', parseExportSnapshot),
});

export function roleProductionAggregateId(owner: WorkspaceOwner, scopeId: string): string {
  if (typeof scopeId !== 'string' || scopeId.length < 1 || scopeId.length > 200 || scopeId === '.' || scopeId === '..' || /[\\/\0]/u.test(scopeId)) {
    throw new WorkspaceContractError('ROLE_PRODUCTION_SCOPE_INVALID', String(scopeId));
  }
  return owner + ':' + scopeId;
}

export function commitRoleProductionRecord(kernel: WorkspaceKernel, input: {
  commandId: string;
  entityType: keyof typeof ROLE_PRODUCTION_ENTITY_REGISTRY;
  entityId: string;
  scopeId: string;
  payload: unknown;
  artifacts?: Array<{ bytes: Uint8Array; mediaType: string }>;
  crashPoint?: WorkspaceCrashPoint;
  now?: string;
  expectedHeadRevisionId?: string | null;
  parentRevisionId?: string | null;
}): WorkspaceCommitResult {
  return commitRoleProductionRecords(kernel, {
    commandId: input.commandId,
    scopeId: input.scopeId,
    expectedHeadRevisionId: input.expectedHeadRevisionId,
    records: [{ entityType: input.entityType, entityId: input.entityId, parentRevisionId: input.parentRevisionId, payload: input.payload }],
    artifacts: input.artifacts,
    crashPoint: input.crashPoint,
    now: input.now,
  });
}

export function commitRoleProductionRecords(kernel: WorkspaceKernel, input: {
  commandId: string;
  scopeId: string;
  records: Array<{
    entityType: keyof typeof ROLE_PRODUCTION_ENTITY_REGISTRY;
    entityId: string;
    payload: unknown;
    parentRevisionId?: string | null;
  }>;
  artifacts?: Array<{ bytes: Uint8Array; mediaType: string }>;
  crashPoint?: WorkspaceCrashPoint;
  now?: string;
  expectedHeadRevisionId?: string | null;
}): WorkspaceCommitResult {
  if (input.records.length < 1) throw new WorkspaceContractError('ROLE_PRODUCTION_RECORDS_REQUIRED', input.commandId);
  const registrations = input.records.map((record) => registeredEntity(record.entityType));
  const owner = registrations[0].owner;
  if (registrations.some((entry) => entry.owner !== owner)) throw new WorkspaceContractError('ROLE_PRODUCTION_OWNER_MIXED', input.commandId);
  const aggregateId = roleProductionAggregateId(owner, input.scopeId);
  const snapshot = kernel.read(owner, aggregateId);
  const records: WorkspaceCommitInput['records'] = input.records.map((record, index) => {
    const current = snapshot.index?.currentRecordHeads.find((ref) => ref.entityType === record.entityType && ref.entityId === record.entityId) ?? null;
    const payload = registrations[index].parser(record.payload) as Record<string, unknown>;
    assertNoCredentialMaterial(payload);
    return { entityType: record.entityType, entityId: record.entityId, parentRevisionId: record.parentRevisionId === undefined ? current?.revisionId ?? null : record.parentRevisionId, payload };
  });
  for (const record of records) {
    if (record.entityType === 'ManualMaskEditDraft') {
      const draft = parseManualMaskEditDraft(record.payload);
      if (draft.workspaceDraftId !== input.scopeId || draft.editDraftId !== record.entityId) throw new WorkspaceContractError('MANUAL_MASK_DRAFT_OWNER_MISMATCH', record.entityId);
    }
    if (record.entityType !== 'ComponentMaskRevision' || record.payload.schemaVersion !== 'component-mask-revision-3') continue;
    const mask = parseComponentMaskRevision(record.payload);
    if (mask.draftId !== input.scopeId || mask.segmentationId !== record.entityId) throw new WorkspaceContractError('MANUAL_MASK_SNAPSHOT_OWNER_MISMATCH', record.entityId);
    if (!('schemaVersion' in mask.editHistory) || mask.editHistory.schemaVersion !== 'mask-snapshots-1' || !mask.manualSource) throw new WorkspaceContractError('MANUAL_MASK_SNAPSHOT_SOURCE_MISSING', record.entityId);
    const draftRevision = mask.editHistory.draftRevision;
    // Resolve the pinned immutable draft, not just its latest head. A newer edit
    // must not make an existing snapshot unreadable or change its provenance.
    const pending = records.filter((entry) => entry.entityType === 'ManualMaskEditDraft').map((entry) => entry.payload);
    const saved = (snapshot.index?.recordRefs ?? []).filter((ref) => ref.entityType === 'ManualMaskEditDraft').map((ref) => kernel.readRecord(ref).payload);
    const source = [...pending, ...saved].find((payload) => payload.revision === draftRevision);
    if (!source) throw new WorkspaceContractError('MANUAL_MASK_SNAPSHOT_DRAFT_MISSING', record.entityId);
    const draft = parseManualMaskEditDraft(source);
    const selected = draft.cursor === 0 ? draft.baseMaskArtifact : draft.entries[draft.cursor - 1].afterMaskArtifact;
    if (draft.workspaceDraftId !== input.scopeId || draft.planRevision !== mask.planRevision || draft.taskId !== mask.taskId
      || draft.componentId !== mask.componentId || draft.normalizedImageRevision !== mask.manualSource.normalizedImageRevision
      || draft.requirementId !== mask.manualSource.requirementId || draft.requirementRevision !== mask.manualSource.requirementRevision
      || draft.requirementInputRevision !== mask.manualSource.requirementInputRevision || draft.cursor !== mask.editHistory.cursor
      || draft.geometry.width !== mask.geometry.width || draft.geometry.height !== mask.geometry.height
      || selected.artifactRef !== mask.maskArtifact.artifactRef || selected.byteLength !== mask.maskArtifact.byteLength) {
      throw new WorkspaceContractError('MANUAL_MASK_SNAPSHOT_BINDING_MISMATCH', record.entityId);
    }
  }
  return kernel.commit({
    commandId: input.commandId,
    owner,
    aggregateId,
    expectedHeadRevisionId: input.expectedHeadRevisionId === undefined ? snapshot.head?.headRevisionId ?? null : input.expectedHeadRevisionId,
    records,
    artifacts: input.artifacts,
    crashPoint: input.crashPoint,
    now: input.now,
  });
}

export function readCurrentRoleProductionRecord(kernel: WorkspaceKernel, input: {
  entityType: keyof typeof ROLE_PRODUCTION_ENTITY_REGISTRY;
  entityId: string;
  scopeId: string;
}): WorkspaceRecordV2 | null {
  const registered = registeredEntity(input.entityType);
  const snapshot = kernel.read(registered.owner, roleProductionAggregateId(registered.owner, input.scopeId));
  const ref = snapshot.index?.currentRecordHeads.find((entry) => entry.entityType === input.entityType && entry.entityId === input.entityId);
  if (!ref) return null;
  const value = kernel.readRecord(ref);
  registered.parser(value.payload);
  return value;
}

function registeredEntity(entityType: string): RegistryEntry {
  const value = ROLE_PRODUCTION_ENTITY_REGISTRY[entityType];
  if (!value) throw new WorkspaceContractError('ROLE_PRODUCTION_ENTITY_UNREGISTERED', entityType);
  return value;
}

function entry(owner: WorkspaceOwner, schemaVersion: string, parser: Parser): RegistryEntry {
  return Object.freeze({ owner, schemaVersion, parser });
}
