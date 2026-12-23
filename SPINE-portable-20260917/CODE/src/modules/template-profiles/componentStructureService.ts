import { canonicalJson } from '../contracts/canonical.ts';
import { parseComponentViewRequirement, type ComponentViewRequirement } from '../role-production/contracts/component-view-requirement.ts';
import { assertComponentStructureBinding, assertComponentStructureFrameContext, componentStructureArtifacts, componentStructureId, parseComponentStructureIdentity, type ComponentStructureIdentity } from '../role-production/contracts/component-structure.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { hashBytes } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';

// A per-component record in the existing template aggregate. Changing its
// interpretation does not rewrite Profile or invalidate generated image inputs.
export class ComponentStructureService {
  readonly kernel: WorkspaceKernel;
  constructor(kernel: WorkspaceKernel) { this.kernel = kernel; }

  read(templateId: string, componentId: string): ComponentStructureIdentity | null {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ComponentStructureIdentity', entityId: componentStructureId(templateId, componentId), scopeId: templateProductionProfileScopeId(templateId) });
    return record ? parseComponentStructureIdentity(record.payload) : null;
  }

  save(input: { profile: TemplateProductionProfile; value: ComponentStructureIdentity; expectedRevision: string | null; artifacts?: Array<{ bytes: Uint8Array; mediaType: string }>; now?: string }): ComponentStructureIdentity {
    const profile = parseTemplateProductionProfile(input.profile), value = parseComponentStructureIdentity(input.value);
    this.assertProfile(profile); assertComponentStructureBinding(value, profile);
    const scopeId = templateProductionProfileScopeId(profile.templateId);
    const snapshot = this.kernel.read('template', roleProductionAggregateId('template', scopeId));
    const current = this.read(profile.templateId, value.componentId);
    if ((current?.revision ?? null) !== input.expectedRevision || value.parentRevision !== input.expectedRevision) throw new Error('COMPONENT_STRUCTURE_HEAD_CONFLICT');
    for (const pointer of componentStructureArtifacts(value)) {
      const supplied = input.artifacts?.find((entry) => hashBytes(entry.bytes) === pointer.sha256);
      if (supplied) {
        if (supplied.mediaType !== pointer.mediaType || supplied.bytes.byteLength !== pointer.byteLength) throw new Error('COMPONENT_STRUCTURE_ARTIFACT_MISMATCH');
      } else this.kernel.readPinnedArtifact(pointer);
    }
    for (const frame of value.evidence.frames) {
      const bytes = input.artifacts?.find((entry) => hashBytes(entry.bytes) === frame.context.sha256)?.bytes ?? this.kernel.readPinnedArtifact(frame.context);
      assertComponentStructureFrameContext(JSON.parse(new TextDecoder().decode(bytes)), value, frame);
    }
    commitRoleProductionRecord(this.kernel, { commandId: `component-structure-${value.revision.slice(7)}`, entityType: 'ComponentStructureIdentity', entityId: value.structureId, scopeId,
      expectedHeadRevisionId: snapshot.head?.headRevisionId ?? null, payload: value, artifacts: input.artifacts, now: input.now });
    return value;
  }

  requireCurrent(profileValue: TemplateProductionProfile, requirementValue: ComponentViewRequirement, expectedRevision: string): ComponentStructureIdentity {
    const profile = parseTemplateProductionProfile(profileValue), requirement = parseComponentViewRequirement(requirementValue);
    this.assertProfile(profile);
    const current = this.read(profile.templateId, requirement.componentId);
    if (!current || current.revision !== expectedRevision) throw new Error('COMPONENT_STRUCTURE_STALE');
    assertComponentStructureBinding(current, profile, requirement);
    if (current.status !== 'reviewed') throw new Error('COMPONENT_STRUCTURE_UNREVIEWED');
    for (const artifact of componentStructureArtifacts(current)) this.kernel.readPinnedArtifact(artifact);
    return current;
  }

  private assertProfile(profile: TemplateProductionProfile): void {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'TemplateProductionProfile', entityId: templateProductionProfileEntityId(profile.templateId), scopeId: templateProductionProfileScopeId(profile.templateId) });
    if (!record || canonicalJson(record.payload) !== canonicalJson(profile)) throw new Error('COMPONENT_STRUCTURE_PROFILE_STALE');
  }
}
