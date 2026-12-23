import { enumeration, exactKeys, hash, record, schema, text } from '../contracts/validation.ts';
import { templateAnalysisManifestEntityId } from '../role-production/identifiers.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type TemplateAnalysisManifestV1 = {
  schemaVersion: 'template-analysis-manifest-1';
  manifestId: string;
  revision: string;
  templateId: string;
  assetFingerprint: string;
  algorithmVersion: string;
  componentSemanticsHash: string;
  sourcePriorityHash: string;
  candidateRulesHash: string;
  specialLogicHash: string;
  weaponLogicHash: string;
  effectLogicHash: string;
  status: 'draft' | 'final';
};

export function parseTemplateAnalysisManifestV1(value: unknown, path = '$'): TemplateAnalysisManifestV1 {
  const source = record(value, path); schema(source, 'template-analysis-manifest-1', path);
  exactKeys(source, ['schemaVersion','manifestId','revision','templateId','assetFingerprint','algorithmVersion','componentSemanticsHash','sourcePriorityHash','candidateRulesHash','specialLogicHash','weaponLogicHash','effectLogicHash','status'], path);
  const parsed: TemplateAnalysisManifestV1 = {
    schemaVersion: 'template-analysis-manifest-1', manifestId: text(source.manifestId, `${path}.manifestId`), revision: hash(source.revision, `${path}.revision`), templateId: text(source.templateId, `${path}.templateId`), assetFingerprint: hash(source.assetFingerprint, `${path}.assetFingerprint`), algorithmVersion: text(source.algorithmVersion, `${path}.algorithmVersion`), componentSemanticsHash: hash(source.componentSemanticsHash, `${path}.componentSemanticsHash`), sourcePriorityHash: hash(source.sourcePriorityHash, `${path}.sourcePriorityHash`), candidateRulesHash: hash(source.candidateRulesHash, `${path}.candidateRulesHash`), specialLogicHash: hash(source.specialLogicHash, `${path}.specialLogicHash`), weaponLogicHash: hash(source.weaponLogicHash, `${path}.weaponLogicHash`), effectLogicHash: hash(source.effectLogicHash, `${path}.effectLogicHash`), status: enumeration(source.status, ['draft','final'] as const, `${path}.status`),
  };
  if (parsed.manifestId !== templateAnalysisManifestEntityId(parsed.templateId)) throw analysisError('TEMPLATE_ANALYSIS_ENTITY_ID_INVALID');
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw analysisError('TEMPLATE_ANALYSIS_REVISION_INVALID');
  return parsed;
}

function analysisError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
