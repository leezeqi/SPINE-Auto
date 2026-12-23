import { parseBounds, type Bounds } from '../contracts/domain.ts';
import { arrayOf, assertUnique, bool, enumeration, exactKeys, finite, hash, isoUtc, nullableText, record, recordOf, schema, stringArray, text, uuidOrHash, uuidV4 } from '../contracts/validation.ts';

export type RevisionAcceptance = 'accepted' | 'accepted-with-error' | 'editing' | 'rejected';
export type ComponentWorkflowAction = 'regenerate' | 'use-original' | 'blank' | 'skip';
export type ComponentRevisionSource = 'model' | 'cut' | 'manual' | 'imported' | 'mixed' | 'original' | 'blank';

export type DesignMaster = {
  masterId: string;
  draftId: string;
  source: 'model' | 'imported' | 'manual' | 'mixed';
  artifactRef: string;
  generationRequestRef: string | null;
  userPrompt: string | null;
  alignment: { x: number; y: number; scaleX: number; scaleY: number; rotation: number; flipX: boolean };
  alignmentConfirmedByUser: boolean;
  createdAt: string;
};
export type ComponentPromptDraft = { componentId: string; componentPrompt: string; repairPrompt: string; updatedAt: string };
export type SkinDraftV1 = {
  schemaVersion: 'skin-draft-1';
  draftId: string;
  templatePin: { templateKey: string; templateFingerprint: string; mappingRevisionId: string };
  title: string;
  masterPrompt: string;
  componentPromptDrafts: Record<string, ComponentPromptDraft>;
  designMasters: DesignMaster[];
  activeDesignMasterId: string | null;
  componentStates: Record<string, { currentRevisionId: string | null; acceptedRevisionId: string | null; acceptance: RevisionAcceptance | null; lastAction: ComponentWorkflowAction | null; skipped: boolean }>;
  revisionRefs: string[];
  generationEvidenceRefs: string[];
  jobRefs: string[];
  createdAt: string;
  updatedAt: string;
};
export type ComponentRevision = {
  revisionId: string;
  draftId: string;
  componentId: string;
  parentRevisionId: string | null;
  source: ComponentRevisionSource;
  fullCanvasArtifactRef: string;
  exportArtifactRef: string;
  exportBounds: Bounds;
  userPrompt: string | null;
  generationEvidenceRef: string | null;
  editEvents: string[];
  diagnosticCodes: string[];
  acceptanceStatus: RevisionAcceptance;
  createdAt: string;
};
export type ComponentRevisionDocumentV1 = ComponentRevision & { schemaVersion: 'component-revision-1' };

export function parseSkinDraftV1(value: unknown): SkinDraftV1 {
  const source = record(value, '$');
  schema(source, 'skin-draft-1', '$');
  exactKeys(source, ['schemaVersion', 'draftId', 'templatePin', 'title', 'masterPrompt', 'componentPromptDrafts', 'designMasters', 'activeDesignMasterId', 'componentStates', 'revisionRefs', 'generationEvidenceRefs', 'jobRefs', 'createdAt', 'updatedAt'], '$');
  const draftId = uuidV4(source.draftId, '$.draftId');
  const pinSource = record(source.templatePin, '$.templatePin');
  exactKeys(pinSource, ['templateKey', 'templateFingerprint', 'mappingRevisionId'], '$.templatePin');
  const prompts = recordOf(source.componentPromptDrafts, '$.componentPromptDrafts', parseComponentPromptDraft);
  for (const [componentId, prompt] of Object.entries(prompts)) {
    uuidOrHash(componentId, `$.componentPromptDrafts.${componentId}`);
    if (componentId !== prompt.componentId) throw new Error(`contract-prompt-key-mismatch at $.componentPromptDrafts.${componentId}`);
  }
  const masters = arrayOf(source.designMasters, '$.designMasters', parseDesignMaster);
  assertUnique(masters.map((entry) => entry.masterId), '$.designMasters');
  for (const master of masters) if (master.draftId !== draftId) throw new Error(`contract-master-draft-mismatch at ${master.masterId}`);
  const activeDesignMasterId = source.activeDesignMasterId === null ? null : uuidV4(source.activeDesignMasterId, '$.activeDesignMasterId');
  if (activeDesignMasterId && !masters.some((entry) => entry.masterId === activeDesignMasterId)) throw new Error('contract-active-master-missing at $.activeDesignMasterId');
  const componentStates = recordOf(source.componentStates, '$.componentStates', parseComponentState);
  for (const componentId of Object.keys(componentStates)) uuidOrHash(componentId, `$.componentStates.${componentId}`);
  return {
    schemaVersion: 'skin-draft-1',
    draftId,
    templatePin: { templateKey: text(pinSource.templateKey, '$.templatePin.templateKey'), templateFingerprint: hash(pinSource.templateFingerprint, '$.templatePin.templateFingerprint'), mappingRevisionId: uuidOrHash(pinSource.mappingRevisionId, '$.templatePin.mappingRevisionId') },
    title: text(source.title, '$.title'),
    masterPrompt: text(source.masterPrompt, '$.masterPrompt', true),
    componentPromptDrafts: prompts,
    designMasters: masters,
    activeDesignMasterId,
    componentStates,
    revisionRefs: stringArray(source.revisionRefs, '$.revisionRefs'),
    generationEvidenceRefs: stringArray(source.generationEvidenceRefs, '$.generationEvidenceRefs'),
    jobRefs: stringArray(source.jobRefs, '$.jobRefs'),
    createdAt: isoUtc(source.createdAt, '$.createdAt'),
    updatedAt: isoUtc(source.updatedAt, '$.updatedAt'),
  };
}

export function parseComponentRevisionDocumentV1(value: unknown): ComponentRevisionDocumentV1 {
  const source = record(value, '$');
  schema(source, 'component-revision-1', '$');
  exactKeys(source, ['schemaVersion', 'revisionId', 'draftId', 'componentId', 'parentRevisionId', 'source', 'fullCanvasArtifactRef', 'exportArtifactRef', 'exportBounds', 'userPrompt', 'generationEvidenceRef', 'editEvents', 'diagnosticCodes', 'acceptanceStatus', 'createdAt'], '$');
  const revisionSource = enumeration(source.source, ['model', 'cut', 'manual', 'imported', 'mixed', 'original', 'blank'] as const, '$.source');
  const parentRevisionId = source.parentRevisionId === null ? null : uuidV4(source.parentRevisionId, '$.parentRevisionId');
  const generationEvidenceRef = nullableText(source.generationEvidenceRef, '$.generationEvidenceRef');
  if (revisionSource === 'mixed' && !parentRevisionId) throw new Error('contract-mixed-parent-required at $.parentRevisionId');
  if (revisionSource === 'model' && !generationEvidenceRef) throw new Error('contract-model-evidence-required at $.generationEvidenceRef');
  return {
    schemaVersion: 'component-revision-1',
    revisionId: uuidV4(source.revisionId, '$.revisionId'),
    draftId: uuidV4(source.draftId, '$.draftId'),
    componentId: uuidOrHash(source.componentId, '$.componentId'),
    parentRevisionId,
    source: revisionSource,
    fullCanvasArtifactRef: text(source.fullCanvasArtifactRef, '$.fullCanvasArtifactRef'),
    exportArtifactRef: text(source.exportArtifactRef, '$.exportArtifactRef'),
    exportBounds: parseBounds(source.exportBounds, '$.exportBounds'),
    userPrompt: nullableText(source.userPrompt, '$.userPrompt'),
    generationEvidenceRef,
    editEvents: stringArray(source.editEvents, '$.editEvents'),
    diagnosticCodes: stringArray(source.diagnosticCodes, '$.diagnosticCodes'),
    acceptanceStatus: enumeration(source.acceptanceStatus, ['editing', 'accepted', 'accepted-with-error', 'rejected'] as const, '$.acceptanceStatus'),
    createdAt: isoUtc(source.createdAt, '$.createdAt'),
  };
}

function parseComponentPromptDraft(value: unknown, path: string): ComponentPromptDraft {
  const source = record(value, path);
  exactKeys(source, ['componentId', 'componentPrompt', 'repairPrompt', 'updatedAt'], path);
  return { componentId: uuidOrHash(source.componentId, `${path}.componentId`), componentPrompt: text(source.componentPrompt, `${path}.componentPrompt`, true), repairPrompt: text(source.repairPrompt, `${path}.repairPrompt`, true), updatedAt: isoUtc(source.updatedAt, `${path}.updatedAt`) };
}
function parseDesignMaster(value: unknown, path: string): DesignMaster {
  const source = record(value, path);
  exactKeys(source, ['masterId', 'draftId', 'source', 'artifactRef', 'generationRequestRef', 'userPrompt', 'alignment', 'alignmentConfirmedByUser', 'createdAt'], path);
  const alignment = record(source.alignment, `${path}.alignment`);
  exactKeys(alignment, ['x', 'y', 'scaleX', 'scaleY', 'rotation', 'flipX'], `${path}.alignment`);
  return {
    masterId: uuidV4(source.masterId, `${path}.masterId`), draftId: uuidV4(source.draftId, `${path}.draftId`), source: enumeration(source.source, ['model', 'imported', 'manual', 'mixed'] as const, `${path}.source`),
    artifactRef: text(source.artifactRef, `${path}.artifactRef`), generationRequestRef: nullableText(source.generationRequestRef, `${path}.generationRequestRef`), userPrompt: nullableText(source.userPrompt, `${path}.userPrompt`),
    alignment: { x: finite(alignment.x, `${path}.alignment.x`), y: finite(alignment.y, `${path}.alignment.y`), scaleX: finite(alignment.scaleX, `${path}.alignment.scaleX`), scaleY: finite(alignment.scaleY, `${path}.alignment.scaleY`), rotation: finite(alignment.rotation, `${path}.alignment.rotation`), flipX: bool(alignment.flipX, `${path}.alignment.flipX`) },
    alignmentConfirmedByUser: bool(source.alignmentConfirmedByUser, `${path}.alignmentConfirmedByUser`), createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
}
function parseComponentState(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['currentRevisionId', 'acceptedRevisionId', 'acceptance', 'lastAction', 'skipped'], path);
  const currentRevisionId = source.currentRevisionId === null ? null : uuidV4(source.currentRevisionId, `${path}.currentRevisionId`);
  const acceptedRevisionId = source.acceptedRevisionId === null ? null : uuidV4(source.acceptedRevisionId, `${path}.acceptedRevisionId`);
  const acceptance = source.acceptance === null ? null : enumeration(source.acceptance, ['accepted', 'accepted-with-error', 'editing', 'rejected'] as const, `${path}.acceptance`);
  const lastAction = source.lastAction === null ? null : enumeration(source.lastAction, ['regenerate', 'use-original', 'blank', 'skip'] as const, `${path}.lastAction`);
  const skipped = bool(source.skipped, `${path}.skipped`);
  if (acceptedRevisionId && !currentRevisionId) throw new Error(`contract-accepted-without-current at ${path}`);
  if (skipped && acceptedRevisionId) throw new Error(`contract-skipped-with-accepted at ${path}`);
  return { currentRevisionId, acceptedRevisionId, acceptance, lastAction, skipped };
}
