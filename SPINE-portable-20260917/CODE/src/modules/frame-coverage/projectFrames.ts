import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import { RENDERED_VISIBILITY_VERSION } from '../frame-capture/visibilityContributionMath.ts';
import { assertFrameCoverageCandidate, compileFrameCoveragePlan, type FrameCoverageCandidate, type FrameCoveragePlan, type FrameCoverageRequirement } from './planner.ts';

export type ProjectFrameCatalog = {
  schemaVersion: 'project-frame-catalog-1';
  projectId: string;
  profileRevision: string;
  parentRevision: string | null;
  visibilityVersion?: typeof RENDERED_VISIBILITY_VERSION;
  candidates: FrameCoverageCandidate[];
  automaticSearch?: { algorithmVersion: 'adaptive-frame-sampling-1'; finiteSampling: true; requirementsRevision?: string; samples: Array<{ animation: string; timeMicros: number; captureHash: string | null; colorSha256: string | null; coveredRequirementIds: string[]; reasonCode: string | null }> };
  revision: string;
};

export function projectFrameCatalogEntityId(projectId: string): string { return `project-frame-catalog-${workspaceHash(projectId).slice(7, 47)}`; }

export function createProjectFrameCatalog(input: { projectId: string; profileRevision: string; previous?: ProjectFrameCatalog | null; candidate: FrameCoverageCandidate; replaceCandidateId?: string | null }): ProjectFrameCatalog {
  const previous = input.previous ?? null;
  if (previous && (previous.projectId !== input.projectId || previous.profileRevision !== input.profileRevision)) throw new Error('PROJECT_FRAME_CATALOG_SCOPE_MISMATCH');
  const retained = measuredProjectFrameCandidates(previous).filter((entry) => entry.candidateId !== input.candidate.candidateId && entry.candidateId !== (input.replaceCandidateId ?? null));
  const core = { schemaVersion: 'project-frame-catalog-1' as const, projectId: input.projectId, profileRevision: input.profileRevision, parentRevision: previous?.revision ?? null, visibilityVersion: RENDERED_VISIBILITY_VERSION, candidates: [...retained, structuredClone(input.candidate)].sort((a, b) => compareUnicodeCodePoints(a.candidateId, b.candidateId)), ...(previous?.visibilityVersion === RENDERED_VISIBILITY_VERSION && previous.automaticSearch ? { automaticSearch: previous.automaticSearch } : {}) };
  return { ...core, revision: workspaceHash(core) };
}

export function parseProjectFrameCatalog(value: unknown): ProjectFrameCatalog {
  if (!value || typeof value !== 'object') throw new Error('PROJECT_FRAME_CATALOG_INVALID');
  const source = value as ProjectFrameCatalog;
  const keys = Object.keys(source).sort().join(',');
  if (keys !== ['candidates','parentRevision','profileRevision','projectId','revision','schemaVersion', ...(source.automaticSearch ? ['automaticSearch'] : []), ...(source.visibilityVersion !== undefined ? ['visibilityVersion'] : [])].sort().join(',') || source.visibilityVersion !== undefined && source.visibilityVersion !== RENDERED_VISIBILITY_VERSION || source.schemaVersion !== 'project-frame-catalog-1' || !Array.isArray(source.candidates) || typeof source.projectId !== 'string' || !isHash(source.profileRevision) || source.parentRevision !== null && !isHash(source.parentRevision)) throw new Error('PROJECT_FRAME_CATALOG_INVALID');
  if (source.automaticSearch) {
    const search = source.automaticSearch;
    if (Object.keys(search).sort().join(',') !== ['algorithmVersion','finiteSampling','samples', ...(search.requirementsRevision !== undefined ? ['requirementsRevision'] : [])].sort().join(',') || search.requirementsRevision !== undefined && !isHash(search.requirementsRevision) || search.algorithmVersion !== 'adaptive-frame-sampling-1' || search.finiteSampling !== true || !Array.isArray(search.samples) || !search.samples.length) throw new Error('PROJECT_FRAME_SEARCH_INVALID');
    const seen = new Set<string>();
    for (const sample of search.samples) {
      const key = `${sample.animation}/${sample.timeMicros}`;
      if (Object.keys(sample).sort().join(',') !== 'animation,captureHash,colorSha256,coveredRequirementIds,reasonCode,timeMicros' || !sample.animation || !Number.isSafeInteger(sample.timeMicros) || sample.timeMicros < 0 || seen.has(key)
        || (sample.captureHash === null ? sample.colorSha256 !== null || sample.reasonCode !== 'FRAME_CAPTURE_BOUNDS_INVALID' : !isHash(sample.captureHash) || !isHash(sample.colorSha256))
        || !Array.isArray(sample.coveredRequirementIds) || sample.coveredRequirementIds.some((id) => typeof id !== 'string') || new Set(sample.coveredRequirementIds).size !== sample.coveredRequirementIds.length
        || ![null, 'FRAME_CAPTURE_BOUNDS_INVALID', 'FRAME_CAPTURE_EMPTY'].includes(sample.reasonCode)
        || sample.reasonCode !== null && sample.coveredRequirementIds.length > 0) throw new Error('PROJECT_FRAME_SEARCH_INVALID');
      seen.add(key);
    }
  }
  if (source.candidates.some((entry, index) => !candidateValid(entry) || index > 0 && compareUnicodeCodePoints(source.candidates[index - 1]!.candidateId, entry.candidateId) >= 0)) throw new Error('PROJECT_FRAME_CATALOG_CANDIDATE_INVALID');
  const { revision, ...core } = source;
  if (revision !== workspaceHash(core)) throw new Error('PROJECT_FRAME_CATALOG_REVISION_INVALID');
  return structuredClone(source);
}

export function planProjectFrames(input: { catalog: ProjectFrameCatalog; requirements: FrameCoverageRequirement[]; minimumVisibleRatio: number }): FrameCoveragePlan {
  return compileFrameCoveragePlan({ requirements: input.requirements, candidates: measuredProjectFrameCandidates(input.catalog), minimumVisibleRatio: input.minimumVisibleRatio });
}

/** Legacy captures remain readable, but unversioned measurements cannot certify coverage. */
export function measuredProjectFrameCandidates(catalog: ProjectFrameCatalog | null): FrameCoverageCandidate[] {
  return (catalog?.candidates ?? []).map((candidate) => catalog?.visibilityVersion === RENDERED_VISIBILITY_VERSION ? structuredClone(candidate) : { ...structuredClone(candidate), measurements: [] });
}

export function frameSearchRequirementsRevision(requirements: unknown): string {
  return workspaceHash({ visibilityVersion: RENDERED_VISIBILITY_VERSION, requirements });
}

function candidateValid(value: unknown): value is FrameCoverageCandidate { try { assertFrameCoverageCandidate(value); return true; } catch { return false; } }
function isHash(value: unknown): value is string { return typeof value === 'string' && /^sha256-[a-f0-9]{64}$/u.test(value); }
