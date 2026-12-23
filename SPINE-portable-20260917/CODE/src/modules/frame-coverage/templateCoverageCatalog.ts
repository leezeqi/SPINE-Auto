import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseComponentViewRequirement, type ComponentViewRequirement } from '../role-production/contracts/component-view-requirement.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import { RENDERED_VISIBILITY_VERSION } from '../frame-capture/visibilityContributionMath.ts';
import { assertFrameCoverageCandidate, type FrameCoverageCandidate } from './planner.ts';

export type TemplateCoverageEntry = {
  requirement: ComponentViewRequirement;
  status: 'covered' | 'gap';
  reasonCode: string | null;
  coveringFramePresetIds: string[];
  recommendedFramePresetId: string | null;
  calibratedFrames?: Array<{ animation: string; timeMicros: number; colorSha256: string }>;
};

export type TemplateFrameCoverage = {
  templateId: string;
  profileRevision: string;
  candidates: FrameCoverageCandidate[];
  requirements: TemplateCoverageEntry[];
  selectedFramePresetIds: string[];
};

export type TemplateFrameCoverageCatalog = {
  schemaVersion: 'template-frame-coverage-catalog-1';
  algorithmVersion: 'normal-source-over-contribution-1';
  visibilityVersion: typeof RENDERED_VISIBILITY_VERSION;
  minimumVisibleRatio: number;
  templates: TemplateFrameCoverage[];
  revision: string;
};

export function parseTemplateFrameCoverageCatalog(value: unknown): TemplateFrameCoverageCatalog {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('TEMPLATE_FRAME_COVERAGE_CATALOG_INVALID');
  const source = value as TemplateFrameCoverageCatalog;
  if (Object.keys(source).sort().join('\0') !== ['algorithmVersion','visibilityVersion','minimumVisibleRatio','revision','schemaVersion','templates'].sort().join('\0')
    || source.schemaVersion !== 'template-frame-coverage-catalog-1'
    || source.algorithmVersion !== 'normal-source-over-contribution-1'
    || source.visibilityVersion !== RENDERED_VISIBILITY_VERSION
    || !(source.minimumVisibleRatio > 0 && source.minimumVisibleRatio <= 1)
    || !Array.isArray(source.templates)) throw new Error('TEMPLATE_FRAME_COVERAGE_CATALOG_INVALID');
  const templateIds = source.templates.map((entry) => entry.templateId);
  if (templateIds.length !== 16 || templateIds.join('\0') !== [...new Set(templateIds)].sort(compareUnicodeCodePoints).join('\0')) throw new Error('TEMPLATE_FRAME_COVERAGE_TEMPLATE_SET_INVALID');
  for (const template of source.templates) validateTemplate(template);
  const { revision, ...core } = source;
  if (revision !== workspaceHash(core)) throw new Error('TEMPLATE_FRAME_COVERAGE_REVISION_INVALID');
  return structuredClone(source);
}

function validateTemplate(template: TemplateFrameCoverage): void {
  if (!template || typeof template !== 'object'
    || Object.keys(template).sort().join('\0') !== ['candidates','profileRevision','requirements','selectedFramePresetIds','templateId'].sort().join('\0')
    || typeof template.templateId !== 'string'
    || !/^sha256-[a-f0-9]{64}$/u.test(template.profileRevision)
    || !Array.isArray(template.candidates)
    || !Array.isArray(template.requirements)
    || !Array.isArray(template.selectedFramePresetIds)) throw new Error('TEMPLATE_FRAME_COVERAGE_TEMPLATE_INVALID');
  const candidateIds = template.candidates.map((entry) => entry.candidateId);
  for (const candidate of template.candidates) assertFrameCoverageCandidate(candidate);
  if (candidateIds.join('\0') !== [...new Set(candidateIds)].sort(compareUnicodeCodePoints).join('\0')) throw new Error('TEMPLATE_FRAME_COVERAGE_CANDIDATES_INVALID');
  if (template.selectedFramePresetIds.join('\0') !== [...new Set(template.selectedFramePresetIds)].sort(compareUnicodeCodePoints).join('\0') || template.selectedFramePresetIds.some((id) => !candidateIds.includes(id))) throw new Error('TEMPLATE_FRAME_COVERAGE_SELECTION_INVALID');
  const requirementIds = [];
  for (const entry of template.requirements) {
    if (!entry || typeof entry !== 'object' || Object.keys(entry).sort().join('\0') !== ['coveringFramePresetIds','reasonCode','recommendedFramePresetId','requirement','status', ...(entry.calibratedFrames !== undefined ? ['calibratedFrames'] : [])].sort().join('\0')) throw new Error('TEMPLATE_FRAME_COVERAGE_REQUIREMENT_INVALID');
    const requirement = parseComponentViewRequirement(entry.requirement);
    if (entry.calibratedFrames !== undefined) {
      if (!Array.isArray(entry.calibratedFrames)) throw new Error('TEMPLATE_STATE_CALIBRATION_INVALID');
      const seen = new Set<string>();
      for (const frame of entry.calibratedFrames) {
        const ref = `frame-state:${frame.animation}:${frame.timeMicros}:${frame.colorSha256}`;
        if (Object.keys(frame).sort().join(',') !== 'animation,colorSha256,timeMicros' || typeof frame.animation !== 'string' || !frame.animation || !Number.isSafeInteger(frame.timeMicros) || frame.timeMicros < 0 || !/^sha256-[a-f0-9]{64}$/u.test(frame.colorSha256) || seen.has(ref) || !requirement.evidenceRefs.includes(ref)) throw new Error('TEMPLATE_STATE_CALIBRATION_INVALID');
        seen.add(ref);
      }
    }
    if (requirement.templateId !== template.templateId || !['covered','gap'].includes(entry.status)
      || entry.coveringFramePresetIds.join('\0') !== [...new Set(entry.coveringFramePresetIds)].sort(compareUnicodeCodePoints).join('\0')
      || entry.coveringFramePresetIds.some((id) => !candidateIds.includes(id))) throw new Error('TEMPLATE_FRAME_COVERAGE_REQUIREMENT_INVALID');
    const covered = entry.coveringFramePresetIds.length > 0;
    if ((entry.status === 'covered') !== covered || (covered ? !entry.recommendedFramePresetId || !entry.coveringFramePresetIds.includes(entry.recommendedFramePresetId) || entry.reasonCode !== null : entry.recommendedFramePresetId !== null || typeof entry.reasonCode !== 'string')) throw new Error('TEMPLATE_FRAME_COVERAGE_REQUIREMENT_STATE_INVALID');
    requirementIds.push(requirement.requirementId);
  }
  if (requirementIds.join('\0') !== [...new Set(requirementIds)].sort(compareUnicodeCodePoints).join('\0')) throw new Error('TEMPLATE_FRAME_COVERAGE_REQUIREMENTS_INVALID');
}
