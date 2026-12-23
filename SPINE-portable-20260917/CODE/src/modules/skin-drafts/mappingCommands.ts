import { compareUnicodeCodePoints, stableTaggedId } from '../contracts/canonical.ts';
import { createMappingRevisionId } from '../template-index/contracts.ts';
import { applyMappingRevisionCommand, MappingContractError, parseMappingRevisionV1, type MappingRevisionCommand, type MappingRevisionV1 } from '../template-index/mapping.ts';

export type DraftMappingCommand = MappingRevisionCommand
  | { command: 'set-component-semantic-group'; expectedMappingRevisionId: string; componentId: string; label: string }
  | { command: 'rename-semantic-group'; expectedMappingRevisionId: string; semanticGroupId: string; label: string };

export async function applyDraftMappingCommand(currentValue: MappingRevisionV1, command: DraftMappingCommand): Promise<MappingRevisionV1> {
  const current = parseMappingRevisionV1(currentValue);
  if (command.expectedMappingRevisionId !== current.mappingRevisionId) throw new MappingContractError('mapping revision changed before this command was applied', 'mapping-revision-conflict');
  if (command.command === 'classify-source' && !['component', 'full-character-reference', 'auxiliary', 'unknown'].includes(command.kind)) throw new MappingContractError('source classification is invalid', 'mapping-source-kind-invalid');
  if (command.command !== 'set-component-semantic-group' && command.command !== 'rename-semantic-group') return applyMappingRevisionCommand(current, command);
  const mappings = structuredClone(current.mappings); let semanticGroups = structuredClone(current.semanticGroups);
  if (command.command === 'set-component-semantic-group') {
    const target = mappings.find((entry) => entry.componentId === command.componentId); if (!target) throw new MappingContractError('component does not exist', 'mapping-component-not-found'); const label = semanticLabel(command.label);
    if (!label) { target.semanticGroupId = null; target.semanticGroupSource = 'ungrouped'; }
    else { let group = semanticGroups.find((entry) => normalized(entry.label) === normalized(label)); if (!group) { group = { semanticGroupId: await stableTaggedId('semantic-group-user', current.templateKey, label), label, order: semanticGroups.reduce((maximum, entry) => Math.max(maximum, entry.order), -1) + 1 }; semanticGroups.push(group); } target.semanticGroupId = group.semanticGroupId; target.semanticGroupSource = 'user'; }
  } else {
    const group = semanticGroups.find((entry) => entry.semanticGroupId === command.semanticGroupId); if (!group) throw new MappingContractError('semantic group does not exist', 'mapping-semantic-group-not-found'); const label = semanticLabel(command.label); if (!label) throw new MappingContractError('semantic group label is empty', 'mapping-semantic-label-invalid'); if (semanticGroups.some((entry) => entry.semanticGroupId !== group.semanticGroupId && normalized(entry.label) === normalized(label))) throw new MappingContractError('semantic group label already exists', 'mapping-semantic-label-conflict'); group.label = label;
  }
  const core = { templateKey: current.templateKey, templateFingerprint: current.templateFingerprint, parentMappingRevisionId: current.mappingRevisionId, semanticGroups, sourceAssets: [...current.sourceAssets].sort((a, b) => compareUnicodeCodePoints(a.relativePath, b.relativePath)), mappings: mappings.sort((a, b) => compareUnicodeCodePoints(a.componentId, b.componentId)), diagnostics: [...current.diagnostics].sort((a, b) => compareUnicodeCodePoints(`${a.code}\0${a.componentId ?? ''}\0${a.messageZh}`, `${b.code}\0${b.componentId ?? ''}\0${b.messageZh}`)) };
  return parseMappingRevisionV1({ schemaVersion: 'template-mapping-revision-1', mappingRevisionId: await createMappingRevisionId(core), ...core });
}
function semanticLabel(value: unknown) { if (typeof value !== 'string') throw new MappingContractError('semantic group label must be text', 'mapping-semantic-label-invalid'); const label = value.normalize('NFKC').trim(); if (Array.from(label).length > 80) throw new MappingContractError('semantic group label is too long', 'mapping-semantic-label-invalid'); return label; }
function normalized(value: string) { return value.normalize('NFKC').toLocaleLowerCase('zh-CN'); }
