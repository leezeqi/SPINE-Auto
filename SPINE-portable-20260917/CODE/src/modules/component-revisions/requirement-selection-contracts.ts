import { enumeration, exactKeys, hash, record, schema, text } from '../contracts/validation.ts';
import { parseComponentViewRequirement, type ComponentViewRequirement } from '../role-production/contracts/component-view-requirement.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type ComponentRequirementInputPins = {
  profileRevision: string;
  identityRevision: string | null;
  styleLockRevision: string | null;
  frameCaptureRevision: string | null;
  generationBackground: 'auto' | 'white' | 'green' | 'blue' | 'red' | 'transparent';
  generationContextRevision?: string;
  componentStructureRevision?: string;
};

export type ComponentRequirementSelection = {
  schemaVersion: 'component-requirement-selection-1';
  selectionId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  requirement: ComponentViewRequirement;
  inputPins: ComponentRequirementInputPins;
  inputRevision: string;
  currentRevision: string | null;
  pinnedRevision: string | null;
};

export function requirementSelectionId(draftId: string, requirementId: string): string {
  return `requirement-selection-${workspaceHash([draftId, requirementId]).slice(7, 47)}`;
}

export function requirementInputRevision(requirement: ComponentViewRequirement, inputPins: ComponentRequirementInputPins): string {
  return workspaceHash({ requirementRevision: requirement.revision, inputPins });
}

export function parseComponentRequirementInputPins(value: unknown, path = '$'): ComponentRequirementInputPins {
  const source = record(value, path);
  exactKeys(source, ['profileRevision', 'identityRevision', 'styleLockRevision', 'frameCaptureRevision', 'generationBackground', ...(Object.hasOwn(source, 'generationContextRevision') ? ['generationContextRevision'] : []), ...(Object.hasOwn(source, 'componentStructureRevision') ? ['componentStructureRevision'] : [])], path);
  return {
    profileRevision: hash(source.profileRevision, `${path}.profileRevision`),
    identityRevision: nullableHash(source.identityRevision, `${path}.identityRevision`),
    styleLockRevision: nullableHash(source.styleLockRevision, `${path}.styleLockRevision`),
    frameCaptureRevision: nullableHash(source.frameCaptureRevision, `${path}.frameCaptureRevision`),
    generationBackground: enumeration(source.generationBackground, ['auto', 'white', 'green', 'blue', 'red', 'transparent'] as const, `${path}.generationBackground`),
    ...(Object.hasOwn(source, 'generationContextRevision') ? { generationContextRevision: hash(source.generationContextRevision, `${path}.generationContextRevision`) } : {}),
    ...(Object.hasOwn(source, 'componentStructureRevision') ? { componentStructureRevision: hash(source.componentStructureRevision, `${path}.componentStructureRevision`) } : {}),
  };
}

export function parseComponentRequirementSelection(value: unknown, path = '$'): ComponentRequirementSelection {
  const source = record(value, path);
  schema(source, 'component-requirement-selection-1', path);
  exactKeys(source, ['schemaVersion', 'selectionId', 'revision', 'parentRevision', 'draftId', 'requirement', 'inputPins', 'inputRevision', 'currentRevision', 'pinnedRevision'], path);
  const parsed: ComponentRequirementSelection = {
    schemaVersion: 'component-requirement-selection-1',
    selectionId: text(source.selectionId, `${path}.selectionId`),
    revision: hash(source.revision, `${path}.revision`),
    parentRevision: nullableHash(source.parentRevision, `${path}.parentRevision`),
    draftId: text(source.draftId, `${path}.draftId`),
    requirement: parseComponentViewRequirement(source.requirement, `${path}.requirement`),
    inputPins: parseComponentRequirementInputPins(source.inputPins, `${path}.inputPins`),
    inputRevision: hash(source.inputRevision, `${path}.inputRevision`),
    currentRevision: nullableHash(source.currentRevision, `${path}.currentRevision`),
    pinnedRevision: nullableHash(source.pinnedRevision, `${path}.pinnedRevision`),
  };
  if (parsed.selectionId !== requirementSelectionId(parsed.draftId, parsed.requirement.requirementId)
    || parsed.inputRevision !== requirementInputRevision(parsed.requirement, parsed.inputPins)
    || (parsed.pinnedRevision !== null && parsed.pinnedRevision !== parsed.currentRevision)) throw new Error('COMPONENT_REQUIREMENT_SELECTION_INVALID');
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw new Error('COMPONENT_REQUIREMENT_SELECTION_REVISION_INVALID');
  return parsed;
}

function nullableHash(value: unknown, path: string): string | null { return value === null ? null : hash(value, path); }
