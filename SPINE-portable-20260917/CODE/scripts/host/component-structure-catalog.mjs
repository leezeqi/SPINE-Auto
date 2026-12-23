import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../../src/modules/contracts/canonical.ts';
import { componentStructureArtifacts, assertComponentStructureBinding, parseComponentStructureIdentity } from '../../src/modules/role-production/contracts/component-structure.ts';
import { ComponentStructureService } from '../../src/modules/template-profiles/componentStructureService.ts';
import { hashBytes, workspaceHash } from '../../src/modules/workspace-kernel/contracts.ts';

export function installReviewedComponentStructures(kernel, projectRoot, profiles) {
  const root = path.join(projectRoot, 'config', 'component-structure-reviews', '216-fire-archer');
  const source = JSON.parse(fs.readFileSync(path.join(root, 'catalog.json'), 'utf8'));
  const { revision, ...core } = source;
  if (source.schemaVersion !== 'component-structure-catalog-1' || revision !== workspaceHash(core)) throw new Error('COMPONENT_STRUCTURE_CATALOG_INVALID');
  const profile = profiles.find((entry) => entry.templateId === source.templateId);
  if (!profile || profile.profileRevision !== source.profileRevision) throw new Error('COMPONENT_STRUCTURE_CATALOG_PROFILE_STALE');
  const records = source.records.map((entry) => parseComponentStructureIdentity(entry));
  if (canonicalJson(records.map((entry) => entry.componentId).sort()) !== canonicalJson(profile.deliveryComponents.map((entry) => entry.componentId).sort())) throw new Error('COMPONENT_STRUCTURE_CATALOG_INCOMPLETE');
  const service = new ComponentStructureService(kernel), pending = [];
  // Validate all pending evidence before the first write; retain existing/user revisions.
  for (const value of records) {
    assertComponentStructureBinding(value, profile);
    if (service.read(profile.templateId, value.componentId)) continue;
    const artifacts = componentStructureArtifacts(value).map((pointer) => {
      const bytes = fs.readFileSync(path.join(root, 'artifacts', pointer.sha256));
      if (bytes.length !== pointer.byteLength || hashBytes(bytes) !== pointer.sha256) throw new Error('COMPONENT_STRUCTURE_CATALOG_ARTIFACT_MISMATCH');
      return { bytes, mediaType: pointer.mediaType };
    });
    pending.push({ value, artifacts });
  }
  for (const item of pending) service.save({ profile, ...item, expectedRevision: null });
  return { installed: pending.length, reviewedTemplateId: profile.templateId, catalogRevision: revision };
}
