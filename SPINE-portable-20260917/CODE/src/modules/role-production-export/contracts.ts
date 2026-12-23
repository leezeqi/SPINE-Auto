import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { parseProducedComponentSource, type ProducedComponentSource } from '../component-revisions/production-source-contracts.ts';
import { parseComponentRequirementInputPins, type ComponentRequirementInputPins } from '../component-revisions/requirement-selection-contracts.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type ExportRequirementResult = {
  requirementId: string;
  componentId: string;
  viewKey: string;
  stateKey: string;
  status: 'available' | 'failed' | 'missing' | 'stale';
  selectionRevision: string;
  currentRevision: string | null;
  pinnedRevision: string | null;
  inputRevision: string;
  inputPins: ComponentRequirementInputPins;
  artifactSha256: string | null;
  productionSource: ProducedComponentSource | null;
};

export type RoleProductionExportSnapshot = {
  schemaVersion: 'role-production-export-snapshot-1'; snapshotId: string; revision: string; parentRevision: string | null; draftId: string;
  inputHeads: { profileRevision: string; planRevision: string; summaryRevision: string; coverageRevision: string | null };
  selectedComponentIds: string[];
  results: Array<{ componentId: string; requirement: 'expected' | 'optional' | 'conditional' | 'diagnostic-only'; status: 'available' | 'failed' | 'skipped' | 'missing' | 'stale' | 'unknown'; entityType: string | null; entityId: string | null; revisionId: string | null; issueCodes: string[] }>;
  requirementResults?: ExportRequirementResult[];
  artifacts: Array<{ relativePath: string; componentId: string; sourceEntityType: string; sourceRevision: string; artifact: ArtifactPointer }>;
  framePresetRefs: Array<{ framePresetId: string; renderHash: string }>;
  provenanceRefs: string[];
  packageStatus: 'complete' | 'partial';
  counts: { available: number; failed: number; skipped: number; missing: number; stale: number; unknown: number; total: number };
  policy: { includeMasters: boolean; includeFrameReferences: boolean; allowPartial: true; qualityCertification: false; sourceProjectFilesIncluded: false };
  frozenHash: string; createdAt: string;
};
export type RoleProductionExportRecord = { schemaVersion: 'role-production-export-record-2'; exportRecordId: string; revision: string; parentRevision: string | null; draftId: string; snapshotRevision: string; packageName: string; packageStatus: 'complete' | 'partial'; manifestSha256: string; receiptSha256: string; directoryTreeSha256: string; directoryAlgorithmVersion: 'role-production-directory-v1'; fileCount: number; byteLength: number; zipSha256: string | null; zipByteLength: number | null; zipAlgorithmVersion: string | null; validation: 'passed'; qualityCertification: false; createdAt: string };
const STATUSES = ['available', 'failed', 'skipped', 'missing', 'stale', 'unknown'] as const;
export function parseRoleProductionExportSnapshot(value: unknown, path = '$'): RoleProductionExportSnapshot {
  const source = record(value, path);
  schema(source, 'role-production-export-snapshot-1', path);
  const hasRequirementResults = Object.hasOwn(source, 'requirementResults');
  exactKeys(source, ['schemaVersion','snapshotId','revision','parentRevision','draftId','inputHeads','selectedComponentIds','results',...(hasRequirementResults ? ['requirementResults'] : []),'artifacts','framePresetRefs','provenanceRefs','packageStatus','counts','policy','frozenHash','createdAt'], path);
  const heads = record(source.inputHeads, `${path}.inputHeads`); exactKeys(heads, ['profileRevision','planRevision','summaryRevision','coverageRevision'], `${path}.inputHeads`);
  const results = arrayOf(source.results, `${path}.results`, (entry, entryPath) => { const item=record(entry,entryPath); exactKeys(item,['componentId','requirement','status','entityType','entityId','revisionId','issueCodes'],entryPath); return { componentId:text(item.componentId,`${entryPath}.componentId`), requirement:enumeration(item.requirement,['expected','optional','conditional','diagnostic-only'] as const,`${entryPath}.requirement`), status:enumeration(item.status,STATUSES,`${entryPath}.status`), entityType:nullableText(item.entityType,`${entryPath}.entityType`), entityId:nullableText(item.entityId,`${entryPath}.entityId`), revisionId:nullableHash(item.revisionId,`${entryPath}.revisionId`), issueCodes:sortedStrings(item.issueCodes,`${entryPath}.issueCodes`) }; }); assertSorted(results.map((e)=>e.componentId),'EXPORT_SNAPSHOT_RESULT_ORDER_INVALID');
  const requirementResults = hasRequirementResults ? arrayOf(source.requirementResults, `${path}.requirementResults`, (entry, entryPath) => {
    const item = record(entry, entryPath);
    exactKeys(item, ['requirementId','componentId','viewKey','stateKey','status','selectionRevision','currentRevision','pinnedRevision','inputRevision','inputPins','artifactSha256','productionSource'], entryPath);
    const parsed: ExportRequirementResult = {
      requirementId: text(item.requirementId, `${entryPath}.requirementId`), componentId: text(item.componentId, `${entryPath}.componentId`),
      viewKey: text(item.viewKey, `${entryPath}.viewKey`), stateKey: text(item.stateKey, `${entryPath}.stateKey`),
      status: enumeration(item.status, ['available','failed','missing','stale'] as const, `${entryPath}.status`),
      selectionRevision: hash(item.selectionRevision, `${entryPath}.selectionRevision`), currentRevision: nullableHash(item.currentRevision, `${entryPath}.currentRevision`),
      pinnedRevision: nullableHash(item.pinnedRevision, `${entryPath}.pinnedRevision`), inputRevision: hash(item.inputRevision, `${entryPath}.inputRevision`),
      inputPins: parseComponentRequirementInputPins(item.inputPins, `${entryPath}.inputPins`), artifactSha256: nullableHash(item.artifactSha256, `${entryPath}.artifactSha256`),
      productionSource: item.productionSource === null ? null : parseProducedComponentSource(item.productionSource, `${entryPath}.productionSource`),
    };
    if ((parsed.pinnedRevision !== null && parsed.pinnedRevision !== parsed.currentRevision)
      || (parsed.status === 'missing') !== (parsed.currentRevision === null)
      || (parsed.status === 'missing' && (parsed.artifactSha256 !== null || parsed.productionSource !== null))
      || (parsed.status === 'available' && !parsed.artifactSha256)
      || (parsed.productionSource && (parsed.productionSource.componentId !== parsed.componentId
        || (parsed.status === 'available' && JSON.stringify(parsed.productionSource.inputPins) !== JSON.stringify(parsed.inputPins))))) {
      throw exportContractError('EXPORT_SNAPSHOT_REQUIREMENT_INVALID');
    }
    return parsed;
  }) : [];
  if (hasRequirementResults) assertSorted(requirementResults.map((entry) => entry.requirementId), 'EXPORT_SNAPSHOT_REQUIREMENT_ORDER_INVALID');
  const artifacts = arrayOf(source.artifacts, `${path}.artifacts`, (entry,entryPath)=>{ const item=record(entry,entryPath); exactKeys(item,['relativePath','componentId','sourceEntityType','sourceRevision','artifact'],entryPath); const relativePath=safeRelativePath(item.relativePath,`${entryPath}.relativePath`); const artifact=parseArtifactPointer(item.artifact,`${entryPath}.artifact`); if(artifact.artifactRef!==`cas:${artifact.sha256}`) throw exportContractError('EXPORT_SNAPSHOT_ARTIFACT_REF_INVALID'); return { relativePath,componentId:text(item.componentId,`${entryPath}.componentId`),sourceEntityType:text(item.sourceEntityType,`${entryPath}.sourceEntityType`),sourceRevision:hash(item.sourceRevision,`${entryPath}.sourceRevision`),artifact }; }); assertSorted(artifacts.map((e)=>e.relativePath),'EXPORT_SNAPSHOT_ARTIFACT_ORDER_INVALID');
  const framePresetRefs=arrayOf(source.framePresetRefs,`${path}.framePresetRefs`,(entry,entryPath)=>{const item=record(entry,entryPath);exactKeys(item,['framePresetId','renderHash'],entryPath);return{framePresetId:text(item.framePresetId,`${entryPath}.framePresetId`),renderHash:hash(item.renderHash,`${entryPath}.renderHash`)}});assertSorted(framePresetRefs.map((e)=>e.framePresetId),'EXPORT_SNAPSHOT_FRAME_ORDER_INVALID');
  const policy=record(source.policy,`${path}.policy`); exactKeys(policy,['includeMasters','includeFrameReferences','allowPartial','qualityCertification','sourceProjectFilesIncluded'],`${path}.policy`); if(typeof policy.includeMasters!=='boolean'||typeof policy.includeFrameReferences!=='boolean'||policy.allowPartial!==true||policy.qualityCertification!==false||policy.sourceProjectFilesIncluded!==false) throw exportContractError('EXPORT_SNAPSHOT_POLICY_INVALID');
  const parsed:RoleProductionExportSnapshot={schemaVersion:'role-production-export-snapshot-1',snapshotId:text(source.snapshotId,`${path}.snapshotId`),revision:hash(source.revision,`${path}.revision`),parentRevision:source.parentRevision===null?null:hash(source.parentRevision,`${path}.parentRevision`),draftId:text(source.draftId,`${path}.draftId`),inputHeads:{profileRevision:hash(heads.profileRevision,`${path}.inputHeads.profileRevision`),planRevision:hash(heads.planRevision,`${path}.inputHeads.planRevision`),summaryRevision:hash(heads.summaryRevision,`${path}.inputHeads.summaryRevision`),coverageRevision:heads.coverageRevision===null?null:hash(heads.coverageRevision,`${path}.inputHeads.coverageRevision`)},selectedComponentIds:sortedStrings(source.selectedComponentIds,`${path}.selectedComponentIds`),results,...(hasRequirementResults?{requirementResults}:{}),artifacts,framePresetRefs,provenanceRefs:sortedStrings(source.provenanceRefs,`${path}.provenanceRefs`),packageStatus:enumeration(source.packageStatus,['complete','partial'] as const,`${path}.packageStatus`),counts:parseCounts(source.counts,`${path}.counts`),policy:{includeMasters:policy.includeMasters,includeFrameReferences:policy.includeFrameReferences,allowPartial:true,qualityCertification:false,sourceProjectFilesIncluded:false},frozenHash:hash(source.frozenHash,`${path}.frozenHash`),createdAt:isoUtc(source.createdAt,`${path}.createdAt`)};
  if(parsed.selectedComponentIds.join('\0')!==results.map((e)=>e.componentId).join('\0')) throw exportContractError('EXPORT_SNAPSHOT_RESULT_SELECTION_INVALID');
  if(artifacts.some((e)=>!parsed.selectedComponentIds.includes(e.componentId))) throw exportContractError('EXPORT_SNAPSHOT_ARTIFACT_SELECTION_INVALID');
  if(requirementResults.some((e)=>!parsed.selectedComponentIds.includes(e.componentId)||(e.productionSource!==null&&e.productionSource.draftId!==parsed.draftId))) throw exportContractError('EXPORT_SNAPSHOT_REQUIREMENT_SELECTION_INVALID');
  const expectedCounts=count(results);const requirementsComplete=!hasRequirementResults||requirementResults.every((entry)=>entry.status==='available');if(JSON.stringify(expectedCounts)!==JSON.stringify(parsed.counts)||(parsed.packageStatus==='complete')!==(parsed.counts.available===parsed.counts.total&&requirementsComplete))throw exportContractError('EXPORT_SNAPSHOT_STATUS_INVALID');
  const {revision,frozenHash,...base}=parsed;if(frozenHash!==workspaceHash(base)||revision!==workspaceHash({...base,frozenHash}))throw exportContractError('EXPORT_SNAPSHOT_HASH_INVALID');return parsed;
}
export function parseRoleProductionExportRecord(value:unknown,path='$'):RoleProductionExportRecord{const source=record(value,path);schema(source,'role-production-export-record-2',path);exactKeys(source,['schemaVersion','exportRecordId','revision','parentRevision','draftId','snapshotRevision','packageName','packageStatus','manifestSha256','receiptSha256','directoryTreeSha256','directoryAlgorithmVersion','fileCount','byteLength','zipSha256','zipByteLength','zipAlgorithmVersion','validation','qualityCertification','createdAt'],path);if(source.qualityCertification!==false)throw exportContractError('EXPORT_RECORD_QUALITY_CLAIM_FORBIDDEN');const parsed:RoleProductionExportRecord={schemaVersion:'role-production-export-record-2',exportRecordId:text(source.exportRecordId,`${path}.exportRecordId`),revision:hash(source.revision,`${path}.revision`),parentRevision:source.parentRevision===null?null:hash(source.parentRevision,`${path}.parentRevision`),draftId:text(source.draftId,`${path}.draftId`),snapshotRevision:hash(source.snapshotRevision,`${path}.snapshotRevision`),packageName:safePackageName(source.packageName,`${path}.packageName`),packageStatus:enumeration(source.packageStatus,['complete','partial'] as const,`${path}.packageStatus`),manifestSha256:hash(source.manifestSha256,`${path}.manifestSha256`),receiptSha256:hash(source.receiptSha256,`${path}.receiptSha256`),directoryTreeSha256:hash(source.directoryTreeSha256,`${path}.directoryTreeSha256`),directoryAlgorithmVersion:enumeration(source.directoryAlgorithmVersion,['role-production-directory-v1']as const,`${path}.directoryAlgorithmVersion`),fileCount:integer(source.fileCount,`${path}.fileCount`,1),byteLength:integer(source.byteLength,`${path}.byteLength`,1),zipSha256:source.zipSha256===null?null:hash(source.zipSha256,`${path}.zipSha256`),zipByteLength:source.zipByteLength===null?null:integer(source.zipByteLength,`${path}.zipByteLength`,1),zipAlgorithmVersion:source.zipAlgorithmVersion===null?null:text(source.zipAlgorithmVersion,`${path}.zipAlgorithmVersion`),validation:enumeration(source.validation,['passed']as const,`${path}.validation`),qualityCertification:false,createdAt:isoUtc(source.createdAt,`${path}.createdAt`)};const zipFields=[parsed.zipSha256,parsed.zipByteLength,parsed.zipAlgorithmVersion],zipCount=zipFields.filter((entry)=>entry!==null).length;if(zipCount!==0&&zipCount!==zipFields.length)throw exportContractError('EXPORT_RECORD_ZIP_TRIPLET_INVALID');const{revision,...core}=parsed;if(revision!==workspaceHash(core))throw exportContractError('EXPORT_RECORD_HASH_INVALID');return parsed}
function parseCounts(value:unknown,path:string){const source=record(value,path);exactKeys(source,[...STATUSES,'total'],path);return{available:integer(source.available,`${path}.available`,0),failed:integer(source.failed,`${path}.failed`,0),skipped:integer(source.skipped,`${path}.skipped`,0),missing:integer(source.missing,`${path}.missing`,0),stale:integer(source.stale,`${path}.stale`,0),unknown:integer(source.unknown,`${path}.unknown`,0),total:integer(source.total,`${path}.total`,0)}}
function count(results:RoleProductionExportSnapshot['results']){return{available:results.filter(e=>e.status==='available').length,failed:results.filter(e=>e.status==='failed').length,skipped:results.filter(e=>e.status==='skipped').length,missing:results.filter(e=>e.status==='missing').length,stale:results.filter(e=>e.status==='stale').length,unknown:results.filter(e=>e.status==='unknown').length,total:results.length}}
export function safeRelativePath(value:unknown,path='$'){const parsed=text(value,path).replaceAll('\\','/');if(parsed.startsWith('/')||/^[A-Za-z]:/u.test(parsed)||parsed.split('/').some(p=>!p||p==='.'||p==='..')||parsed.includes('\0'))throw exportContractError('EXPORT_PATH_INVALID');return parsed}
export function safePackageName(value:unknown,path='$'){const parsed=text(value,path);if(!/^[A-Za-z0-9][A-Za-z0-9._-]{2,100}$/u.test(parsed)||parsed==='.'||parsed==='..')throw exportContractError('EXPORT_PACKAGE_NAME_INVALID');return parsed}
function sortedStrings(value:unknown,path:string){const parsed=arrayOf(value,path,(entry,entryPath)=>text(entry,entryPath));assertSorted(parsed,`EXPORT_STRING_ORDER_INVALID:${path}`);return parsed}function assertSorted(values:string[],code:string){if(new Set(values).size!==values.length||values.some((v,i)=>i>0&&values[i-1]>=v))throw exportContractError(code)}function nullableText(value:unknown,path:string){return value===null?null:text(value,path)}function nullableHash(value:unknown,path:string){return value===null?null:hash(value,path)}
export function exportContractError(code:string):Error&{code:string}{return Object.assign(new Error(code),{code})}
