import { canonicalJson } from '../contracts/canonical.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { parseProductionDraft } from '../role-production/contracts/production.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { commitRoleProductionRecords, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { ComponentRequirementSelectionService } from '../component-revisions/requirement-selection.ts';
import { requirementInputRevision } from '../component-revisions/requirement-selection-contracts.ts';
import { effectiveStyleRules, parseStyleBaseline, parseStyleLock, parseStyleRules, styleLockId, type StyleLock } from './contracts.ts';

export class StyleLockService {
  private readonly kernel: WorkspaceKernel;
  constructor(kernel: WorkspaceKernel) { this.kernel = kernel; }

  read(draftId: string): StyleLock | null {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'StyleLock', entityId: styleLockId(draftId), scopeId: draftId });
    const result = record ? parseStyleLock(record.payload) : null;
    if (result && result.draftId !== draftId) throw new Error('STYLE_LOCK_PROJECT_INVALID');
    return result;
  }

  history(draftId: string): StyleLock[] {
    return (this.kernel.read('production', roleProductionAggregateId('production', draftId)).index?.recordRefs ?? [])
      .filter((entry) => entry.entityType === 'StyleLock' && entry.entityId === styleLockId(draftId))
      .map((entry) => parseStyleLock(this.kernel.readRecord(entry).payload));
  }

  configure(input: { draftId: string; profile: TemplateProductionProfile; expectedRevision: string | null; userOverrides: StyleLock['userOverrides']; referenceRefs: StyleLock['referenceRefs'] }): StyleLock {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', input.draftId));
    const profile = parseTemplateProductionProfile(input.profile);
    const project = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProductionDraft', entityId: input.draftId, scopeId: input.draftId });
    if (!project) throw new Error('STYLE_LOCK_PROJECT_MISSING');
    const draft = parseProductionDraft(project.payload);
    if (draft.status === 'cancelled') throw new Error('STYLE_LOCK_PROJECT_NOT_ACTIVE');
    if (draft.templateId !== profile.templateId || draft.profileRevision !== profile.profileRevision) throw new Error('STYLE_LOCK_PROFILE_MISMATCH');
    const authority = this.kernel.read('template', roleProductionAggregateId('template', templateProductionProfileScopeId(profile.templateId)));
    const profiles = (authority.index?.recordRefs ?? []).filter((entry) => entry.entityType === 'TemplateProductionProfile' && entry.entityId === templateProductionProfileEntityId(profile.templateId)).map((entry) => parseTemplateProductionProfile(this.kernel.readRecord(entry).payload)).filter((entry) => entry.profileRevision === profile.profileRevision);
    if (!profiles.length || profiles.some((entry) => canonicalJson(entry) !== canonicalJson(profile))) throw new Error('STYLE_LOCK_PROFILE_AUTHORITY_INVALID');
    const current = this.read(input.draftId);
    if ((current?.revision ?? null) !== input.expectedRevision) throw new Error('STYLE_LOCK_REVISION_CONFLICT');
    const userOverrides = parseStyleRules(input.userOverrides).sort((left, right) => left.field < right.field ? -1 : left.field > right.field ? 1 : 0);
    const baselineRef = profile.styleBaseline ?? referenceStyleBaseline(profile.templateId, input.referenceRefs);
    const core = {
      schemaVersion: 'style-lock-1' as const, styleLockId: styleLockId(input.draftId), draftId: input.draftId,
      templateId: profile.templateId, profileRevision: profile.profileRevision, parentRevision: current?.revision ?? null,
      baselineRef, referenceRefs: [...input.referenceRefs].sort((left, right) => left.sha256 < right.sha256 ? -1 : left.sha256 > right.sha256 ? 1 : 0),
      rules: effectiveStyleRules(baselineRef, userOverrides), userOverrides, scope: 'project' as const,
      algorithmVersion: 'style-lock-rules-1' as const, status: baselineRef ? 'configured' as const : 'baseline-missing' as const,
    };
    const parsed = parseStyleLock({ ...core, revision: workspaceHash(core) });
    for (const reference of parsed.referenceRefs) this.kernel.readPinnedArtifact(reference);
    if (current) {
      const { revision: ignoredRevision, parentRevision: ignoredParent, ...old } = current;
      const { parentRevision: ignoredNewParent, ...next } = core;
      if (canonicalJson(old) === canonicalJson(next)) return current;
    }
    const requirements = new ComponentRequirementSelectionService(this.kernel);
    const inputs = requirements.list(input.draftId).map(({ requirement, selection }) => {
      const inputPins = { ...selection.inputPins, styleLockRevision: parsed.revision };
      return { requirement, inputPins, inputRevision: requirementInputRevision(requirement, inputPins) };
    });
    const selections = requirements.prepareInputUpdates(input.draftId, inputs);
    commitRoleProductionRecords(this.kernel, { commandId: `style-lock-${parsed.revision}`, scopeId: input.draftId, expectedHeadRevisionId: snapshot.head?.headRevisionId ?? null, records: [
      { entityType: 'StyleLock', entityId: parsed.styleLockId, payload: parsed },
      ...selections.map((selection) => ({ entityType: 'ComponentRequirementSelection', entityId: selection.selectionId, payload: selection })),
      ...(draft.planHead ? [{ entityType: 'ProductionDraft', entityId: input.draftId, payload: parseProductionDraft({ ...draft, planHead: null, currentStage: 'identity-resolved', status: 'active', workspaceRevision: snapshot.current.workspaceRootSha256 }) }] : []),
    ] });
    return parsed;
  }

  project(draftId: string) {
    const current = this.read(draftId);
    return { status: current?.status ?? 'baseline-missing', revision: current?.revision ?? null, baselineRevision: current?.baselineRef?.revision ?? null, rules: current?.rules ?? [], userOverrides: current?.userOverrides ?? [], referenceCount: current?.referenceRefs.length ?? 0, generationBlocked: false as const, visualVerification: 'not-verified' as const, generationBinding: 'request-connected' as const };
  }
}

// A source-pinned consistency policy, not automatic visual style extraction.
function referenceStyleBaseline(templateId: string, references: StyleLock['referenceRefs']) {
  if (!references.length) return null;
  const evidenceRefs = references.map((entry) => entry.artifactRef).sort();
  const core = {
    schemaVersion: 'style-baseline-1' as const, templateId, algorithmVersion: 'reference-drawing-consistency-1',
    rules: [
      { field: 'brushwork' as const, value: '沿用固定画法参考图的笔触与边缘处理，不继承参考角色内容', evidenceRefs },
      { field: 'coloring' as const, value: '沿用固定画法参考图的上色方式和色阶组织；新角色固有配色由用户描述决定', evidenceRefs },
      { field: 'linework' as const, value: '沿用固定画法参考图的轮廓线表现与内外线条关系', evidenceRefs },
      { field: 'material-rendering' as const, value: '沿用固定画法参考图的材质绘制方式；不固定服装、装备或材质种类', evidenceRefs },
      { field: 'shading' as const, value: '沿用固定画法参考图的阴影分层与明暗边缘处理，不锁定角色身份或动作', evidenceRefs },
    ],
  };
  return parseStyleBaseline({ ...core, revision: workspaceHash(core) });
}
