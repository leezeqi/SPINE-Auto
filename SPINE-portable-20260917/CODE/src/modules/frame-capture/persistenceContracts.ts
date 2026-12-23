import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { arrayOf, bool, enumeration, exactKeys, hash, integer, isoUtc, nullableText, record, schema, text, uuidV4 } from '../contracts/validation.ts';
import { frameCaptureIndexEntityId, frameCaptureRevisionEntityId, frameCaptureValidationEntityId, profileFrameBindingEntityId, projectFrameSelectionEntityId, templateCaptureRunReceiptEntityId, templatePreparationTaskScopeKey } from '../role-production/identifiers.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export const CAPTURE_ARTIFACT_KINDS = ['alpha', 'color', 'slot-id', 'target-alpha'] as const;
export type CaptureArtifactKind = typeof CAPTURE_ARTIFACT_KINDS[number];

export type CaptureSpecV2 = {
  schemaVersion: 'capture-spec-2';
  templateId: string;
  assetFingerprints: string[];
  runtime: { runtimeVersion: '3.8'; runtimeSourceHash: string; rendererVersion: string; environmentClass: string };
  animationName: string;
  timeMicros: number;
  loop: boolean;
  skinName: string | null;
  canvas: { width: number; height: number; padding: number };
  visibilityMode: 'full-frame' | 'attachment-isolation';
  hiddenSlotIndices: number[];
  isolationTarget: string | null;
  requiredArtifacts: CaptureArtifactKind[];
  captureAlgorithmVersion: string;
  captureSpecHash: string;
};

export type FrameCaptureArtifactRef = { artifactRef: string; sha256: string; mediaType: 'image/png'; byteLength: number };
export type FrameCaptureRevisionV2 = {
  schemaVersion: 'frame-capture-revision-2';
  captureRevisionId: string;
  revision: string;
  ownerKind: 'template' | 'production';
  scopeId: string;
  captureSpec: CaptureSpecV2;
  taskRunScopeKey: string;
  validationPass: 'screening' | 'A' | 'B';
  attemptId: string;
  artifacts: { color: FrameCaptureArtifactRef; alpha: FrameCaptureArtifactRef; slotId: FrameCaptureArtifactRef | null; targetAlpha: FrameCaptureArtifactRef | null };
  pixelEvidence: { rgbaSha256: string; alphaPixels: number; edgePixels: number };
  completedAt: string;
};

export type TemplateCaptureRunReceiptV1 = {
  schemaVersion: 'template-capture-run-receipt-1';
  receiptId: string;
  revision: string;
  templateId: string;
  taskRunScopeKey: string;
  validationPass: 'screening' | 'A' | 'B';
  attemptId: string;
  captureRevisionId: string;
  captureRevisionHash: string;
  artifacts: FrameCaptureArtifactRef[];
  status: 'completed';
  completedAt: string;
};

export type FrameCaptureValidationRevisionV1 = {
  schemaVersion: 'frame-capture-validation-revision-1';
  validationId: string;
  revision: string;
  templateId: string;
  captureSpecHash: string;
  runAReceiptRevision: string;
  runBReceiptRevision: string;
  captureARevision: string;
  captureBRevision: string;
  stableCaptureHash: string;
  boundaryChecks: Array<{ checkId: string; passed: boolean; evidenceRefs: string[] }>;
  status: 'passed' | 'failed';
};

export type FrameCaptureIndexV1 = {
  schemaVersion: 'frame-capture-index-1';
  indexId: string;
  revision: string;
  templateId: string;
  entries: Array<{ captureSpecHash: string; validationRevision: string; selectedCaptureRevision: string }>;
};

export type ProfileFrameBindingRevisionV1 = {
  schemaVersion: 'profile-frame-binding-revision-1';
  bindingId: string;
  revision: string;
  templateId: string;
  profileRevision: string;
  profileContentHash: string;
  frameCaptureIndexRevision: string;
  entries: Array<{ framePresetId: string; captureSpecHash: string; validationRevision: string; selectedCaptureRevision: string }>;
};

export type ProjectFrameSelectionRevisionV1 = {
  schemaVersion: 'project-frame-selection-revision-1';
  selectionId: string;
  revision: string;
  projectId: string;
  draftId: string;
  profileRevision: string;
  entries: Array<{ framePresetId: string; source: 'template' | 'project-override'; captureRevision: string }>;
};

export type ProjectFrameSelectionRevisionV2 = Omit<ProjectFrameSelectionRevisionV1, 'schemaVersion'> & {
  schemaVersion: 'project-frame-selection-revision-2';
  referenceMode: 'system' | 'manual';
  selectionOrigin: 'default' | 'user';
  recommendationRevision: string;
  selectedWeaponReferenceRevisions: string[];
};

export type ProjectFrameSelectionRevision = ProjectFrameSelectionRevisionV1 | ProjectFrameSelectionRevisionV2;

export function parseCaptureSpecV2(value: unknown, path = '$'): CaptureSpecV2 {
  const source = record(value, path); schema(source, 'capture-spec-2', path);
  exactKeys(source, ['schemaVersion','templateId','assetFingerprints','runtime','animationName','timeMicros','loop','skinName','canvas','visibilityMode','hiddenSlotIndices','isolationTarget','requiredArtifacts','captureAlgorithmVersion','captureSpecHash'], path);
  const runtime = record(source.runtime, `${path}.runtime`); exactKeys(runtime, ['runtimeVersion','runtimeSourceHash','rendererVersion','environmentClass'], `${path}.runtime`);
  const canvas = record(source.canvas, `${path}.canvas`); exactKeys(canvas, ['width','height','padding'], `${path}.canvas`);
  const parsed: CaptureSpecV2 = {
    schemaVersion: 'capture-spec-2', templateId: text(source.templateId, `${path}.templateId`),
    assetFingerprints: sortedHashes(source.assetFingerprints, `${path}.assetFingerprints`),
    runtime: { runtimeVersion: enumeration(runtime.runtimeVersion, ['3.8'] as const, `${path}.runtime.runtimeVersion`), runtimeSourceHash: hash(runtime.runtimeSourceHash, `${path}.runtime.runtimeSourceHash`), rendererVersion: text(runtime.rendererVersion, `${path}.runtime.rendererVersion`), environmentClass: text(runtime.environmentClass, `${path}.runtime.environmentClass`) },
    animationName: text(source.animationName, `${path}.animationName`), timeMicros: integer(source.timeMicros, `${path}.timeMicros`, 0), loop: bool(source.loop, `${path}.loop`), skinName: nullableText(source.skinName, `${path}.skinName`),
    canvas: { width: integer(canvas.width, `${path}.canvas.width`, 1), height: integer(canvas.height, `${path}.canvas.height`, 1), padding: integer(canvas.padding, `${path}.canvas.padding`, 0) },
    visibilityMode: enumeration(source.visibilityMode, ['full-frame','attachment-isolation'] as const, `${path}.visibilityMode`),
    hiddenSlotIndices: sortedIntegers(source.hiddenSlotIndices, `${path}.hiddenSlotIndices`), isolationTarget: nullableText(source.isolationTarget, `${path}.isolationTarget`),
    requiredArtifacts: sortedArtifacts(source.requiredArtifacts, `${path}.requiredArtifacts`), captureAlgorithmVersion: text(source.captureAlgorithmVersion, `${path}.captureAlgorithmVersion`), captureSpecHash: hash(source.captureSpecHash, `${path}.captureSpecHash`),
  };
  if ((parsed.visibilityMode === 'attachment-isolation') !== (parsed.isolationTarget !== null)) throw captureContractError('CAPTURE_SPEC_ISOLATION_INVALID');
  const { captureSpecHash, ...core } = parsed;
  if (captureSpecHash !== workspaceHash(core)) throw captureContractError('CAPTURE_SPEC_HASH_INVALID');
  return parsed;
}

export function withCaptureSpecHash(value: Omit<CaptureSpecV2, 'captureSpecHash'>): CaptureSpecV2 {
  return parseCaptureSpecV2({ ...value, captureSpecHash: workspaceHash(value) });
}

export function parseFrameCaptureRevisionV2(value: unknown, path = '$'): FrameCaptureRevisionV2 {
  const source = record(value, path); schema(source, 'frame-capture-revision-2', path);
  exactKeys(source, ['schemaVersion','captureRevisionId','revision','ownerKind','scopeId','captureSpec','taskRunScopeKey','validationPass','attemptId','artifacts','pixelEvidence','completedAt'], path);
  const artifacts = record(source.artifacts, `${path}.artifacts`); exactKeys(artifacts, ['color','alpha','slotId','targetAlpha'], `${path}.artifacts`);
  const pixels = record(source.pixelEvidence, `${path}.pixelEvidence`); exactKeys(pixels, ['rgbaSha256','alphaPixels','edgePixels'], `${path}.pixelEvidence`);
  const parsed: FrameCaptureRevisionV2 = {
    schemaVersion: 'frame-capture-revision-2', captureRevisionId: text(source.captureRevisionId, `${path}.captureRevisionId`), revision: hash(source.revision, `${path}.revision`), ownerKind: enumeration(source.ownerKind, ['template','production'] as const, `${path}.ownerKind`), scopeId: text(source.scopeId, `${path}.scopeId`), captureSpec: parseCaptureSpecV2(source.captureSpec, `${path}.captureSpec`), taskRunScopeKey: hash(source.taskRunScopeKey, `${path}.taskRunScopeKey`), validationPass: enumeration(source.validationPass, ['screening','A','B'] as const, `${path}.validationPass`), attemptId: uuidV4(source.attemptId, `${path}.attemptId`),
    artifacts: { color: parseArtifact(artifacts.color, `${path}.artifacts.color`), alpha: parseArtifact(artifacts.alpha, `${path}.artifacts.alpha`), slotId: artifacts.slotId === null ? null : parseArtifact(artifacts.slotId, `${path}.artifacts.slotId`), targetAlpha: artifacts.targetAlpha === null ? null : parseArtifact(artifacts.targetAlpha, `${path}.artifacts.targetAlpha`) },
    pixelEvidence: { rgbaSha256: hash(pixels.rgbaSha256, `${path}.pixelEvidence.rgbaSha256`), alphaPixels: integer(pixels.alphaPixels, `${path}.pixelEvidence.alphaPixels`, 0), edgePixels: integer(pixels.edgePixels, `${path}.pixelEvidence.edgePixels`, 0) }, completedAt: isoUtc(source.completedAt, `${path}.completedAt`),
  };
  if (parsed.captureRevisionId !== frameCaptureRevisionEntityId(parsed.ownerKind, parsed.scopeId, parsed.captureSpec.captureSpecHash)) throw captureContractError('FRAME_CAPTURE_ENTITY_ID_INVALID');
  if (parsed.captureSpec.requiredArtifacts.some((kind) => artifactForKind(parsed.artifacts, kind) === null)) throw captureContractError('FRAME_CAPTURE_REQUIRED_ARTIFACT_MISSING');
  const { revision, ...core } = parsed; if (revision !== workspaceHash(core)) throw captureContractError('FRAME_CAPTURE_REVISION_INVALID'); return parsed;
}

export function parseTemplateFrameCaptureRevisionV2(value: unknown, path = '$'): FrameCaptureRevisionV2 {
  const parsed = parseFrameCaptureRevisionV2(value, path);
  if (parsed.ownerKind !== 'template' || parsed.scopeId !== parsed.captureSpec.templateId) throw captureContractError('TEMPLATE_FRAME_CAPTURE_OWNER_INVALID');
  const expectedScopeKey = templatePreparationTaskScopeKey({ templateId: parsed.captureSpec.templateId, captureSpecHash: parsed.captureSpec.captureSpecHash, validationPass: parsed.validationPass, algorithmVersion: parsed.captureSpec.captureAlgorithmVersion });
  if (parsed.taskRunScopeKey !== expectedScopeKey) throw captureContractError('TEMPLATE_FRAME_CAPTURE_TASK_SCOPE_INVALID');
  return parsed;
}

export function parseProjectFrameCaptureRevisionV2(value: unknown, path = '$'): FrameCaptureRevisionV2 {
  const parsed = parseFrameCaptureRevisionV2(value, path);
  if (parsed.ownerKind !== 'production') throw captureContractError('PROJECT_FRAME_CAPTURE_OWNER_INVALID');
  return parsed;
}

export function parseTemplateCaptureRunReceiptV1(value: unknown, path = '$'): TemplateCaptureRunReceiptV1 { const source=record(value,path);schema(source,'template-capture-run-receipt-1',path);exactKeys(source,['schemaVersion','receiptId','revision','templateId','taskRunScopeKey','validationPass','attemptId','captureRevisionId','captureRevisionHash','artifacts','status','completedAt'],path);const taskRunScopeKey=hash(source.taskRunScopeKey,`${path}.taskRunScopeKey`),artifacts=sortedEntries(source.artifacts,`${path}.artifacts`,['artifactRef','sha256','mediaType','byteLength'],parseArtifact,'artifactRef');if(artifacts.length<2)throw captureContractError('CAPTURE_RECEIPT_ARTIFACTS_REQUIRED');const parsed:TemplateCaptureRunReceiptV1={schemaVersion:'template-capture-run-receipt-1',receiptId:text(source.receiptId,`${path}.receiptId`),revision:hash(source.revision,`${path}.revision`),templateId:text(source.templateId,`${path}.templateId`),taskRunScopeKey,validationPass:enumeration(source.validationPass,['screening','A','B']as const,`${path}.validationPass`),attemptId:uuidV4(source.attemptId,`${path}.attemptId`),captureRevisionId:text(source.captureRevisionId,`${path}.captureRevisionId`),captureRevisionHash:hash(source.captureRevisionHash,`${path}.captureRevisionHash`),artifacts,status:enumeration(source.status,['completed']as const,`${path}.status`),completedAt:isoUtc(source.completedAt,`${path}.completedAt`)};if(parsed.receiptId!==templateCaptureRunReceiptEntityId(taskRunScopeKey))throw captureContractError('CAPTURE_RECEIPT_ENTITY_ID_INVALID');const{revision,...core}=parsed;if(revision!==workspaceHash(core))throw captureContractError('CAPTURE_RECEIPT_REVISION_INVALID');return parsed;}

export function parseFrameCaptureValidationRevisionV1(value: unknown, path = '$'): FrameCaptureValidationRevisionV1 {
  const source=record(value,path);schema(source,'frame-capture-validation-revision-1',path);exactKeys(source,['schemaVersion','validationId','revision','templateId','captureSpecHash','runAReceiptRevision','runBReceiptRevision','captureARevision','captureBRevision','stableCaptureHash','boundaryChecks','status'],path);
  const parsed:FrameCaptureValidationRevisionV1={schemaVersion:'frame-capture-validation-revision-1',validationId:text(source.validationId,`${path}.validationId`),revision:hash(source.revision,`${path}.revision`),templateId:text(source.templateId,`${path}.templateId`),captureSpecHash:hash(source.captureSpecHash,`${path}.captureSpecHash`),runAReceiptRevision:hash(source.runAReceiptRevision,`${path}.runAReceiptRevision`),runBReceiptRevision:hash(source.runBReceiptRevision,`${path}.runBReceiptRevision`),captureARevision:hash(source.captureARevision,`${path}.captureARevision`),captureBRevision:hash(source.captureBRevision,`${path}.captureBRevision`),stableCaptureHash:hash(source.stableCaptureHash,`${path}.stableCaptureHash`),boundaryChecks:arrayOf(source.boundaryChecks,`${path}.boundaryChecks`,parseBoundaryCheck),status:enumeration(source.status,['passed','failed']as const,`${path}.status`)};
  if(parsed.validationId!==frameCaptureValidationEntityId(parsed.templateId,parsed.captureSpecHash))throw captureContractError('FRAME_VALIDATION_ENTITY_ID_INVALID');if(parsed.runAReceiptRevision===parsed.runBReceiptRevision||parsed.captureARevision===parsed.captureBRevision)throw captureContractError('FRAME_VALIDATION_AB_REUSE_FORBIDDEN');if(parsed.status==='passed'&&parsed.boundaryChecks.some((entry)=>!entry.passed))throw captureContractError('FRAME_VALIDATION_BOUNDARY_FAILED');const{revision,...core}=parsed;if(revision!==workspaceHash(core))throw captureContractError('FRAME_VALIDATION_REVISION_INVALID');return parsed;
}

export function parseFrameCaptureIndexV1(value:unknown,path='$'):FrameCaptureIndexV1{const source=record(value,path);schema(source,'frame-capture-index-1',path);exactKeys(source,['schemaVersion','indexId','revision','templateId','entries'],path);const templateId=text(source.templateId,`${path}.templateId`);const entries=sortedEntries(source.entries,`${path}.entries`,['captureSpecHash','validationRevision','selectedCaptureRevision'],(item,itemPath)=>({captureSpecHash:hash(item.captureSpecHash,`${itemPath}.captureSpecHash`),validationRevision:hash(item.validationRevision,`${itemPath}.validationRevision`),selectedCaptureRevision:hash(item.selectedCaptureRevision,`${itemPath}.selectedCaptureRevision`)}),'captureSpecHash');const parsed={schemaVersion:'frame-capture-index-1' as const,indexId:text(source.indexId,`${path}.indexId`),revision:hash(source.revision,`${path}.revision`),templateId,entries};if(parsed.indexId!==frameCaptureIndexEntityId(templateId))throw captureContractError('FRAME_INDEX_ENTITY_ID_INVALID');return hashed(parsed,'FRAME_INDEX_REVISION_INVALID');}
export function parseProfileFrameBindingRevisionV1(value:unknown,path='$'):ProfileFrameBindingRevisionV1{const source=record(value,path);schema(source,'profile-frame-binding-revision-1',path);exactKeys(source,['schemaVersion','bindingId','revision','templateId','profileRevision','profileContentHash','frameCaptureIndexRevision','entries'],path);const templateId=text(source.templateId,`${path}.templateId`),profileRevision=hash(source.profileRevision,`${path}.profileRevision`);const entries=sortedEntries(source.entries,`${path}.entries`,['framePresetId','captureSpecHash','validationRevision','selectedCaptureRevision'],(item,itemPath)=>({framePresetId:text(item.framePresetId,`${itemPath}.framePresetId`),captureSpecHash:hash(item.captureSpecHash,`${itemPath}.captureSpecHash`),validationRevision:hash(item.validationRevision,`${itemPath}.validationRevision`),selectedCaptureRevision:hash(item.selectedCaptureRevision,`${itemPath}.selectedCaptureRevision`)}),'framePresetId');const parsed={schemaVersion:'profile-frame-binding-revision-1' as const,bindingId:text(source.bindingId,`${path}.bindingId`),revision:hash(source.revision,`${path}.revision`),templateId,profileRevision,profileContentHash:hash(source.profileContentHash,`${path}.profileContentHash`),frameCaptureIndexRevision:hash(source.frameCaptureIndexRevision,`${path}.frameCaptureIndexRevision`),entries};if(parsed.bindingId!==profileFrameBindingEntityId(templateId,profileRevision))throw captureContractError('PROFILE_FRAME_BINDING_ENTITY_ID_INVALID');return hashed(parsed,'PROFILE_FRAME_BINDING_REVISION_INVALID');}
export function parseProjectFrameSelectionRevisionV1(value:unknown,path='$'):ProjectFrameSelectionRevision{const source=record(value,path);const v2=source.schemaVersion==='project-frame-selection-revision-2';schema(source,v2?'project-frame-selection-revision-2':'project-frame-selection-revision-1',path);exactKeys(source,['schemaVersion','selectionId','revision','projectId','draftId','profileRevision','entries',...(v2?['referenceMode','selectionOrigin','recommendationRevision','selectedWeaponReferenceRevisions']:[])],path);const projectId=text(source.projectId,`${path}.projectId`);const entries=sortedEntries(source.entries,`${path}.entries`,['framePresetId','source','captureRevision'],(item,itemPath)=>({framePresetId:text(item.framePresetId,`${itemPath}.framePresetId`),source:enumeration(item.source,['template','project-override']as const,`${itemPath}.source`),captureRevision:hash(item.captureRevision,`${itemPath}.captureRevision`)}),'framePresetId');if(entries.length>200)throw captureContractError('PROJECT_FRAME_SELECTION_LIMIT_EXCEEDED');const common={selectionId:text(source.selectionId,`${path}.selectionId`),revision:hash(source.revision,`${path}.revision`),projectId,draftId:text(source.draftId,`${path}.draftId`),profileRevision:hash(source.profileRevision,`${path}.profileRevision`),entries};const parsed:ProjectFrameSelectionRevision=v2?{schemaVersion:'project-frame-selection-revision-2',...common,referenceMode:enumeration(source.referenceMode,['system','manual']as const,`${path}.referenceMode`),selectionOrigin:enumeration(source.selectionOrigin,['default','user']as const,`${path}.selectionOrigin`),recommendationRevision:hash(source.recommendationRevision,`${path}.recommendationRevision`),selectedWeaponReferenceRevisions:sortedHashes(source.selectedWeaponReferenceRevisions,`${path}.selectedWeaponReferenceRevisions`)}:{schemaVersion:'project-frame-selection-revision-1',...common};if(v2&&parsed.selectedWeaponReferenceRevisions.length>200)throw captureContractError('PROJECT_FRAME_WEAPON_SELECTION_LIMIT_EXCEEDED');if(parsed.selectionId!==projectFrameSelectionEntityId(projectId)||(v2&&parsed.projectId!==parsed.draftId))throw captureContractError('PROJECT_FRAME_SELECTION_ENTITY_ID_INVALID');return hashed(parsed,'PROJECT_FRAME_SELECTION_REVISION_INVALID');}
export const parseProjectFrameSelectionRevision = parseProjectFrameSelectionRevisionV1;

function parseArtifact(value:unknown,path:string):FrameCaptureArtifactRef{const source=record(value,path);exactKeys(source,['artifactRef','sha256','mediaType','byteLength'],path);return{artifactRef:text(source.artifactRef,`${path}.artifactRef`),sha256:hash(source.sha256,`${path}.sha256`),mediaType:enumeration(source.mediaType,['image/png']as const,`${path}.mediaType`),byteLength:integer(source.byteLength,`${path}.byteLength`,1)};}
function parseBoundaryCheck(value:unknown,path:string){const source=record(value,path);exactKeys(source,['checkId','passed','evidenceRefs'],path);return{checkId:text(source.checkId,`${path}.checkId`),passed:bool(source.passed,`${path}.passed`),evidenceRefs:sortedTexts(source.evidenceRefs,`${path}.evidenceRefs`)};}
function artifactForKind(artifacts:FrameCaptureRevisionV2['artifacts'],kind:CaptureArtifactKind){return kind==='color'?artifacts.color:kind==='alpha'?artifacts.alpha:kind==='slot-id'?artifacts.slotId:artifacts.targetAlpha;}
function sortedArtifacts(value:unknown,path:string){const result=arrayOf(value,path,(entry,itemPath)=>enumeration(entry,CAPTURE_ARTIFACT_KINDS,itemPath));return sortedUnique(result,path);}
function sortedHashes(value:unknown,path:string){return sortedUnique(arrayOf(value,path,(entry,itemPath)=>hash(entry,itemPath)),path);}
function sortedTexts(value:unknown,path:string){return sortedUnique(arrayOf(value,path,(entry,itemPath)=>text(entry,itemPath)),path);}
function sortedIntegers(value:unknown,path:string){return sortedUnique(arrayOf(value,path,(entry,itemPath)=>integer(entry,itemPath,0)),path,(a,b)=>a-b);}
function sortedUnique<T>(values:T[],path:string,compare:(a:T,b:T)=>number=(a,b)=>compareUnicodeCodePoints(String(a),String(b))){if(new Set(values).size!==values.length||values.some((entry,index)=>index>0&&compare(values[index-1],entry)>=0))throw captureContractError(`CAPTURE_ARRAY_ORDER_INVALID:${path}`);return values;}
function sortedEntries<T>(value:unknown,path:string,keys:string[],parse:(source:Record<string,unknown>,path:string)=>T,key:keyof T):T[]{const result=arrayOf(value,path,(entry,itemPath)=>{const source=record(entry,itemPath);exactKeys(source,keys,itemPath);return parse(source,itemPath);});return sortedUnique(result,path,(a,b)=>compareUnicodeCodePoints(String(a[key]),String(b[key])));}
function hashed<T extends{revision:string}>(parsed:T,code:string):T{const{revision,...core}=parsed;if(revision!==workspaceHash(core))throw captureContractError(code);return parsed;}
function captureContractError(code:string):Error&{code:string}{return Object.assign(new Error(code),{code});}
