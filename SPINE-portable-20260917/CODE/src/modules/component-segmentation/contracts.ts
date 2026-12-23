import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type ManualMaskSource = {
  productionImageRevision: string; normalizedImageRevision: string; normalizedArtifactSha256: string;
  requirementId: string; requirementRevision: string; requirementInputRevision: string; userActionId: string;
};

export type LegacyMaskEditHistory = {
  baseRevision: string | null;
  commands: Array<{ commandId: string; kind: 'brush' | 'eraser'; points: Array<{ x: number; y: number }>; radius: number }>;
  appliedCommandCount: number;
};
export type SnapshotMaskEditHistory = { schemaVersion:'mask-snapshots-1'; draftRevision:string; cursor:number; maskArtifact:ArtifactPointer };
export type ComponentMaskRevision = {
  schemaVersion: 'component-mask-revision-1' | 'component-mask-revision-2' | 'component-mask-revision-3';
  manualSource?: ManualMaskSource;
  segmentationId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  planRevision: string;
  taskId: string;
  componentId: string;
  pixelOwnerId: string;
  inputHeads: {
    profileRevision: string;
    detectionRevision: string | null;
    foregroundMaskRevision: string | null;
    registrationRevision: string | null;
  };
  strategy: 'alpha' | 'region' | 'flood' | 'template-mask' | 'frame-guided' | 'user-mask' | 'combined' | 'edited';
  sourceActionId: string | null;
  maskArtifact: ArtifactPointer;
  geometry: { width: number; height: number };
  alphaStats: { transparent: number; semitransparent: number; opaque: number; alphaHash: string };
  algorithm: {
    id: string;
    version: '1.0.0';
    parametersHash: string;
    sourceEvidenceRefs: string[];
  };
  editHistory: LegacyMaskEditHistory | SnapshotMaskEditHistory;
  decision: { status: 'pending' | 'accepted'; userActionId: string | null };
  technical: { contentGateApplied: false; blocksProgress: false };
  createdAt: string;
};

export function parseComponentMaskRevision(value: unknown, path = '$'): ComponentMaskRevision {
  const source = record(value, path);
  const snapshot = source.schemaVersion === 'component-mask-revision-3';
  const manual = source.schemaVersion === 'component-mask-revision-2' || snapshot;
  schema(source, snapshot ? 'component-mask-revision-3' : manual ? 'component-mask-revision-2' : 'component-mask-revision-1', path);
  exactKeys(source, [
    'schemaVersion', 'segmentationId', 'revision', 'parentRevision', 'draftId', 'planRevision',
    'taskId', 'componentId', 'pixelOwnerId', 'inputHeads', 'strategy', 'sourceActionId',
    'maskArtifact', 'geometry', 'alphaStats', 'algorithm', 'editHistory', 'decision',
    'technical', 'createdAt', ...(manual ? ['manualSource'] : []),
  ], path);

  const heads = record(source.inputHeads, `${path}.inputHeads`);
  exactKeys(heads, ['profileRevision', 'detectionRevision', 'foregroundMaskRevision', 'registrationRevision'], `${path}.inputHeads`);

  const artifact = parseArtifactPointer(source.maskArtifact, `${path}.maskArtifact`);
  if (artifact.artifactRef !== `cas:${artifact.sha256}` || artifact.mediaType !== 'image/png') {
    throw componentMaskError('COMPONENT_MASK_ARTIFACT_INVALID');
  }

  const geometrySource = record(source.geometry, `${path}.geometry`);
  exactKeys(geometrySource, ['width', 'height'], `${path}.geometry`);
  const width = integer(geometrySource.width, `${path}.geometry.width`, 1);
  const height = integer(geometrySource.height, `${path}.geometry.height`, 1);
  if (width > 8192 || height > 8192 || width * height > 16_777_216) {
    throw componentMaskError('COMPONENT_MASK_GEOMETRY_TOO_LARGE');
  }

  const statsSource = record(source.alphaStats, `${path}.alphaStats`);
  exactKeys(statsSource, ['transparent', 'semitransparent', 'opaque', 'alphaHash'], `${path}.alphaStats`);

  const algorithmSource = record(source.algorithm, `${path}.algorithm`);
  exactKeys(algorithmSource, ['id', 'version', 'parametersHash', 'sourceEvidenceRefs'], `${path}.algorithm`);
  const sourceEvidenceRefs = arrayOf(algorithmSource.sourceEvidenceRefs, `${path}.algorithm.sourceEvidenceRefs`, (entry, entryPath) => text(entry, entryPath));
  if (sourceEvidenceRefs.join('\0') !== [...new Set(sourceEvidenceRefs)].sort().join('\0')) {
    throw componentMaskError('COMPONENT_MASK_EVIDENCE_ORDER_INVALID');
  }

  const editSource = record(source.editHistory, `${path}.editHistory`);
  let editHistory: LegacyMaskEditHistory | SnapshotMaskEditHistory;
  if (snapshot) {
    schema(editSource, 'mask-snapshots-1', `${path}.editHistory`);
    exactKeys(editSource, ['schemaVersion', 'draftRevision', 'cursor', 'maskArtifact'], `${path}.editHistory`);
    editHistory = { schemaVersion:'mask-snapshots-1', draftRevision:hash(editSource.draftRevision,`${path}.editHistory.draftRevision`), cursor:integer(editSource.cursor,`${path}.editHistory.cursor`,0), maskArtifact:maskArtifact(editSource.maskArtifact,`${path}.editHistory.maskArtifact`) };
  } else {
    exactKeys(editSource, ['baseRevision', 'commands', 'appliedCommandCount'], `${path}.editHistory`);
    const commands = arrayOf(editSource.commands, `${path}.editHistory.commands`, parseCommand);
    const appliedCommandCount = integer(editSource.appliedCommandCount, `${path}.editHistory.appliedCommandCount`, 0);
    if (appliedCommandCount > commands.length || new Set(commands.map((entry) => entry.commandId)).size !== commands.length) throw componentMaskError('COMPONENT_MASK_EDIT_HISTORY_INVALID');
    editHistory = { baseRevision:editSource.baseRevision===null?null:hash(editSource.baseRevision,`${path}.editHistory.baseRevision`), commands, appliedCommandCount };
  }

  const decisionSource = record(source.decision, `${path}.decision`);
  exactKeys(decisionSource, ['status', 'userActionId'], `${path}.decision`);
  const decisionStatus = enumeration(decisionSource.status, ['pending', 'accepted'] as const, `${path}.decision.status`);
  const decisionAction = decisionSource.userActionId === null ? null : text(decisionSource.userActionId, `${path}.decision.userActionId`);
  if ((decisionStatus === 'accepted') !== (decisionAction !== null)) {
    throw componentMaskError('COMPONENT_MASK_DECISION_INVALID');
  }

  const technicalSource = record(source.technical, `${path}.technical`);
  exactKeys(technicalSource, ['contentGateApplied', 'blocksProgress'], `${path}.technical`);
  if (technicalSource.contentGateApplied !== false || technicalSource.blocksProgress !== false) {
    throw componentMaskError('COMPONENT_MASK_CONTENT_GATE_FORBIDDEN');
  }

  const manualSource = manual ? parseManualMaskSource(source.manualSource, `${path}.manualSource`) : undefined;
  const parsed: ComponentMaskRevision = {
    schemaVersion: snapshot ? 'component-mask-revision-3' : manual ? 'component-mask-revision-2' : 'component-mask-revision-1',
    ...(manualSource ? { manualSource } : {}),
    segmentationId: text(source.segmentationId, `${path}.segmentationId`),
    revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    draftId: text(source.draftId, `${path}.draftId`),
    planRevision: hash(source.planRevision, `${path}.planRevision`),
    taskId: text(source.taskId, `${path}.taskId`),
    componentId: text(source.componentId, `${path}.componentId`),
    pixelOwnerId: text(source.pixelOwnerId, `${path}.pixelOwnerId`),
    inputHeads: {
      profileRevision: hash(heads.profileRevision, `${path}.inputHeads.profileRevision`),
      detectionRevision: manual && heads.detectionRevision === null ? null : hash(heads.detectionRevision, `${path}.inputHeads.detectionRevision`),
      foregroundMaskRevision: manual && heads.foregroundMaskRevision === null ? null : hash(heads.foregroundMaskRevision, `${path}.inputHeads.foregroundMaskRevision`),
      registrationRevision: heads.registrationRevision === null ? null : hash(heads.registrationRevision, `${path}.inputHeads.registrationRevision`),
    },
    strategy: enumeration(source.strategy, ['alpha', 'region', 'flood', 'template-mask', 'frame-guided', 'user-mask', 'combined', 'edited'] as const, `${path}.strategy`),
    sourceActionId: source.sourceActionId === null ? null : text(source.sourceActionId, `${path}.sourceActionId`),
    maskArtifact: artifact,
    geometry: { width, height },
    alphaStats: {
      transparent: integer(statsSource.transparent, `${path}.alphaStats.transparent`, 0),
      semitransparent: integer(statsSource.semitransparent, `${path}.alphaStats.semitransparent`, 0),
      opaque: integer(statsSource.opaque, `${path}.alphaStats.opaque`, 0),
      alphaHash: hash(statsSource.alphaHash, `${path}.alphaStats.alphaHash`),
    },
    algorithm: {
      id: text(algorithmSource.id, `${path}.algorithm.id`),
      version: enumeration(algorithmSource.version, ['1.0.0'] as const, `${path}.algorithm.version`),
      parametersHash: hash(algorithmSource.parametersHash, `${path}.algorithm.parametersHash`),
      sourceEvidenceRefs,
    },
    editHistory,
    decision: { status: decisionStatus, userActionId: decisionAction },
    technical: { contentGateApplied: false, blocksProgress: false },
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };

  const pixelCount = parsed.geometry.width * parsed.geometry.height;
  if (manualSource && ((!snapshot && parsed.strategy !== 'user-mask') || (snapshot && parsed.strategy !== 'edited') || parsed.sourceActionId !== manualSource.userActionId
    || parsed.inputHeads.detectionRevision !== null || parsed.inputHeads.foregroundMaskRevision !== null || parsed.inputHeads.registrationRevision !== null
    || parsed.alphaStats.semitransparent + parsed.alphaStats.opaque === 0)) throw componentMaskError('COMPONENT_MANUAL_MASK_SOURCE_INVALID');
  const isEdited = parsed.strategy === 'edited';
  const isUserMask = parsed.strategy === 'user-mask';
  if (
    parsed.alphaStats.transparent + parsed.alphaStats.semitransparent + parsed.alphaStats.opaque !== pixelCount
    || (snapshot ? (!isEdited || parsed.editHistory.schemaVersion !== 'mask-snapshots-1' || parsed.editHistory.maskArtifact.sha256 !== parsed.maskArtifact.sha256) : (isEdited !== (parsed.editHistory.baseRevision !== null && parsed.editHistory.commands.length > 0) || (!isEdited && (parsed.editHistory.commands.length !== 0 || parsed.editHistory.appliedCommandCount !== 0))))
    || (!snapshot && isUserMask !== (parsed.sourceActionId !== null))
    || parsed.algorithm.id !== `component-${parsed.strategy}-v1`
  ) {
    throw componentMaskError('COMPONENT_MASK_STATE_INVALID');
  }

  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw componentMaskError('COMPONENT_MASK_REVISION_INVALID');
  return parsed;
}

export type ManualMaskEditDraft = {
  schemaVersion:'manual-mask-edit-draft-1'; editDraftId:string; revision:string; parentRevision:string|null; workspaceDraftId:string;
  planRevision:string; taskId:string; componentId:string; imageKey:string; normalizedImageRevision:string; normalizedPixelHash:string;
  requirementId:string; requirementRevision:string; requirementInputRevision:string; selectionRevision:string; geometry:{width:number;height:number};
  baseMaskArtifact:ArtifactPointer; entries:Array<{commandId:string;kind:'brush'|'eraser'|'fill'|'clear';parameters:{points:Array<{x:number;y:number}>;radius:number}|{x:number;y:number;tolerance:number}|Record<string,never>;beforeMaskArtifact:ArtifactPointer;afterMaskArtifact:ArtifactPointer;algorithmVersion:'mask-edit-snapshot-1.0.0'}>;
  cursor:number; status:'active'|'discarded'; createdAt:string;
};

export function parseManualMaskEditDraft(value:unknown,path='$'):ManualMaskEditDraft{
  const source=record(value,path);schema(source,'manual-mask-edit-draft-1',path);exactKeys(source,['schemaVersion','editDraftId','revision','parentRevision','workspaceDraftId','planRevision','taskId','componentId','imageKey','normalizedImageRevision','normalizedPixelHash','requirementId','requirementRevision','requirementInputRevision','selectionRevision','geometry','baseMaskArtifact','entries','cursor','status','createdAt'],path);
  const geometrySource=record(source.geometry,`${path}.geometry`);exactKeys(geometrySource,['width','height'],`${path}.geometry`);const width=integer(geometrySource.width,`${path}.geometry.width`,1),height=integer(geometrySource.height,`${path}.geometry.height`,1);if(width>8192||height>8192||width*height>16_777_216)throw componentMaskError('MANUAL_MASK_DRAFT_GEOMETRY_TOO_LARGE');
  const baseMaskArtifact=maskArtifact(source.baseMaskArtifact,`${path}.baseMaskArtifact`);let previous=baseMaskArtifact.sha256;
  const entries=arrayOf(source.entries,`${path}.entries`,(entry,entryPath)=>{const item=record(entry,entryPath);exactKeys(item,['commandId','kind','parameters','beforeMaskArtifact','afterMaskArtifact','algorithmVersion'],entryPath);const kind=enumeration(item.kind,['brush','eraser','fill','clear'] as const,`${entryPath}.kind`);const beforeMaskArtifact=maskArtifact(item.beforeMaskArtifact,`${entryPath}.beforeMaskArtifact`),afterMaskArtifact=maskArtifact(item.afterMaskArtifact,`${entryPath}.afterMaskArtifact`);if(beforeMaskArtifact.sha256!==previous)throw componentMaskError('MANUAL_MASK_DRAFT_BEFORE_HASH_INVALID');previous=afterMaskArtifact.sha256;const parameters=parseSnapshotParameters(item.parameters,kind,`${entryPath}.parameters`,width,height);return{commandId:text(item.commandId,`${entryPath}.commandId`),kind,parameters,beforeMaskArtifact,afterMaskArtifact,algorithmVersion:enumeration(item.algorithmVersion,['mask-edit-snapshot-1.0.0'] as const,`${entryPath}.algorithmVersion`)};});
  if(new Set(entries.map(entry=>entry.commandId)).size!==entries.length)throw componentMaskError('MANUAL_MASK_DRAFT_COMMAND_DUPLICATE');const cursor=integer(source.cursor,`${path}.cursor`,0);if(cursor>entries.length)throw componentMaskError('MANUAL_MASK_DRAFT_CURSOR_INVALID');
  const parsed:ManualMaskEditDraft={schemaVersion:'manual-mask-edit-draft-1',editDraftId:text(source.editDraftId,`${path}.editDraftId`),revision:hash(source.revision,`${path}.revision`),parentRevision:source.parentRevision===null?null:hash(source.parentRevision,`${path}.parentRevision`),workspaceDraftId:text(source.workspaceDraftId,`${path}.workspaceDraftId`),planRevision:hash(source.planRevision,`${path}.planRevision`),taskId:text(source.taskId,`${path}.taskId`),componentId:text(source.componentId,`${path}.componentId`),imageKey:hash(source.imageKey,`${path}.imageKey`),normalizedImageRevision:hash(source.normalizedImageRevision,`${path}.normalizedImageRevision`),normalizedPixelHash:hash(source.normalizedPixelHash,`${path}.normalizedPixelHash`),requirementId:text(source.requirementId,`${path}.requirementId`),requirementRevision:hash(source.requirementRevision,`${path}.requirementRevision`),requirementInputRevision:hash(source.requirementInputRevision,`${path}.requirementInputRevision`),selectionRevision:hash(source.selectionRevision,`${path}.selectionRevision`),geometry:{width,height},baseMaskArtifact,entries,cursor,status:enumeration(source.status,['active','discarded'] as const,`${path}.status`),createdAt:isoUtc(source.createdAt,`${path}.createdAt`)};
  const{revision,...core}=parsed;if(revision!==workspaceHash(core))throw componentMaskError('MANUAL_MASK_DRAFT_REVISION_INVALID');return parsed;
}

function parseSnapshotParameters(value:unknown,kind:'brush'|'eraser'|'fill'|'clear',path:string,width:number,height:number){const source=record(value,path);if(kind==='clear'){exactKeys(source,[],path);return{};}if(kind==='fill'){exactKeys(source,['x','y','tolerance'],path);const x=integer(source.x,`${path}.x`,0),y=integer(source.y,`${path}.y`,0),tolerance=integer(source.tolerance,`${path}.tolerance`,0);if(x>=width||y>=height||tolerance>255)throw componentMaskError('MANUAL_MASK_DRAFT_FILL_INVALID');return{x,y,tolerance};}exactKeys(source,['points','radius'],path);const points=arrayOf(source.points,`${path}.points`,(entry,entryPath)=>{const point=record(entry,entryPath);exactKeys(point,['x','y'],entryPath);if(typeof point.x!=='number'||!Number.isFinite(point.x)||typeof point.y!=='number'||!Number.isFinite(point.y))throw componentMaskError('COMPONENT_MASK_POINT_INVALID');return{x:point.x,y:point.y};});const radius=integer(source.radius,`${path}.radius`,1);if(points.length<1||radius>256)throw componentMaskError('COMPONENT_MASK_EDIT_COMMAND_INVALID');return{points,radius};}

function maskArtifact(value:unknown,path:string):ArtifactPointer{const artifact=parseArtifactPointer(value,path);if(artifact.artifactRef!==`cas:${artifact.sha256}`||artifact.mediaType!=='image/png')throw componentMaskError('COMPONENT_MASK_ARTIFACT_INVALID');return artifact;}

function parseManualMaskSource(value: unknown, path: string): ManualMaskSource {
  const source = record(value, path);
  const hashes = ['productionImageRevision', 'normalizedImageRevision', 'normalizedArtifactSha256', 'requirementRevision', 'requirementInputRevision'] as const;
  exactKeys(source, [...hashes, 'requirementId', 'userActionId'], path);
  return { ...Object.fromEntries(hashes.map((key) => [key, hash(source[key], `${path}.${key}`)])) as Pick<ManualMaskSource, typeof hashes[number]>, requirementId: text(source.requirementId, `${path}.requirementId`), userActionId: text(source.userActionId, `${path}.userActionId`) };
}

function parseCommand(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['commandId', 'kind', 'points', 'radius'], path);
  const points = arrayOf(source.points, `${path}.points`, (entry, entryPath) => {
    const point = record(entry, entryPath);
    exactKeys(point, ['x', 'y'], entryPath);
    if (typeof point.x !== 'number' || !Number.isFinite(point.x) || typeof point.y !== 'number' || !Number.isFinite(point.y)) {
      throw componentMaskError('COMPONENT_MASK_POINT_INVALID');
    }
    return { x: point.x, y: point.y };
  });
  const radius = integer(source.radius, `${path}.radius`, 1);
  if (points.length < 1 || radius > 256) throw componentMaskError('COMPONENT_MASK_EDIT_COMMAND_INVALID');
  return {
    commandId: text(source.commandId, `${path}.commandId`),
    kind: enumeration(source.kind, ['brush', 'eraser'] as const, `${path}.kind`),
    points,
    radius,
  };
}

export function componentMaskError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
