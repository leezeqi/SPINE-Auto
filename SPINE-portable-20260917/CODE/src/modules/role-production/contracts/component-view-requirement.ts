import { arrayOf, enumeration, exactKeys, hash, record, schema, text } from '../../contracts/validation.ts';
import { workspaceHash } from '../../workspace-kernel/contracts.ts';

export type ComponentViewRequirement = {
  schemaVersion: 'component-view-requirement-1';
  requirementId: string;
  revision: string;
  templateId: string;
  componentId: string;
  viewKey: string;
  stateKey: string;
  attachmentUseRefs: string[];
  pixelOwnerKey: string;
  evidenceRefs: string[];
  sourceStatus: 'observable' | 'isolation-only' | 'source-only' | 'unobservable';
  fallbackStrategyIds: string[];
};

export function componentViewRequirementId(templateId: string, componentId: string, viewKey: string, stateKey: string): string {
  return `component-view-${workspaceHash([templateId, componentId, viewKey, stateKey]).slice(7, 47)}`;
}

export function parseComponentViewRequirement(value: unknown, path = '$'): ComponentViewRequirement {
  const source = record(value, path);
  schema(source, 'component-view-requirement-1', path);
  exactKeys(source, ['schemaVersion', 'requirementId', 'revision', 'templateId', 'componentId', 'viewKey', 'stateKey', 'attachmentUseRefs', 'pixelOwnerKey', 'evidenceRefs', 'sourceStatus', 'fallbackStrategyIds'], path);
  const parsed: ComponentViewRequirement = {
    schemaVersion: 'component-view-requirement-1',
    requirementId: text(source.requirementId, `${path}.requirementId`),
    revision: hash(source.revision, `${path}.revision`),
    templateId: text(source.templateId, `${path}.templateId`),
    componentId: text(source.componentId, `${path}.componentId`),
    viewKey: text(source.viewKey, `${path}.viewKey`),
    stateKey: text(source.stateKey, `${path}.stateKey`),
    attachmentUseRefs: strings(source.attachmentUseRefs, `${path}.attachmentUseRefs`),
    pixelOwnerKey: text(source.pixelOwnerKey, `${path}.pixelOwnerKey`),
    evidenceRefs: strings(source.evidenceRefs, `${path}.evidenceRefs`),
    sourceStatus: enumeration(source.sourceStatus, ['observable', 'isolation-only', 'source-only', 'unobservable'] as const, `${path}.sourceStatus`),
    fallbackStrategyIds: strings(source.fallbackStrategyIds, `${path}.fallbackStrategyIds`),
  };
  if (!parsed.evidenceRefs.length || parsed.requirementId !== componentViewRequirementId(parsed.templateId, parsed.componentId, parsed.viewKey, parsed.stateKey)) throw new Error('COMPONENT_VIEW_REQUIREMENT_ID_OR_EVIDENCE_INVALID');
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw new Error('COMPONENT_VIEW_REQUIREMENT_REVISION_INVALID');
  return parsed;
}

function strings(value: unknown, path: string): string[] {
  const values = arrayOf(value, path, text);
  if (values.join('\0') !== [...new Set(values)].sort().join('\0')) throw new Error('COMPONENT_VIEW_REQUIREMENT_STRING_ORDER_INVALID');
  return values;
}
