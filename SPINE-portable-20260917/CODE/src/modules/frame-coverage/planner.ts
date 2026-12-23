import { compareUnicodeCodePoints } from '../contracts/canonical.ts';

export type FrameCoverageRequirement = {
  requirementId: string;
  componentId: string;
  viewKey: string;
  stateKey: string;
  attachmentUseRefs: string[];
  calibratedFrames?: Array<{ animation: string; timeMicros: number; colorSha256: string }>;
};

export type FrameCoverageMeasurement = {
  requirementId: string;
  viewKey: string;
  stateKey: string;
  activeAttachmentUseRefs: string[];
  status: 'measured' | 'unknown' | 'invalid';
  visibleRatio: number | null;
  sourceAlphaSum: number;
  contributionAlphaSum: number | null;
  edgePixels: number;
  canvasClipped: boolean;
  blendMode: 'normal' | 'add' | 'multiply' | 'screen' | 'unsupported';
};

export type FrameCoverageCandidate = {
  candidateId: string;
  origin: 'system' | 'manual-project';
  animation: string;
  timeMicros: number;
  captureRevision: string | null;
  equivalenceKey: string;
  renderable: boolean;
  sourceStatus: 'observable' | 'isolation-only' | 'source-only' | 'unobservable';
  deformationScore: number | null;
  potentialRequirementIds?: string[];
  requestedComponentIds?: string[];
  coveredComponentIds?: string[];
  measurements?: FrameCoverageMeasurement[];
};

export type FrameCoveragePlan = {
  selectedCandidateIds: string[];
  coveredRequirementIds: string[];
  uncoveredRequirementIds: string[];
  recaptureCandidateIds: string[];
  responsibilities: Array<{ candidateId: string; requirementIds: string[]; componentIds: string[] }>;
  rejectedCoverage: Array<{ candidateId: string; requirementId: string; reasonCode: string }>;
  imageCount: number;
};

export function assertFrameCoverageCandidate(value: unknown): asserts value is FrameCoverageCandidate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('FRAME_COVERAGE_CANDIDATE_INVALID');
  const candidate = value as FrameCoverageCandidate;
  const allowed = ['animation','candidateId','captureRevision','coveredComponentIds','deformationScore','equivalenceKey','measurements','origin','potentialRequirementIds','renderable','requestedComponentIds','sourceStatus','timeMicros'];
  if (Object.keys(candidate).some((key) => !allowed.includes(key)) || typeof candidate.candidateId !== 'string' || !candidate.candidateId
    || !['system','manual-project'].includes(candidate.origin) || typeof candidate.animation !== 'string' || !candidate.animation
    || !Number.isSafeInteger(candidate.timeMicros) || candidate.timeMicros < 0
    || candidate.captureRevision !== null && !/^sha256-[a-f0-9]{64}$/u.test(candidate.captureRevision)
    || typeof candidate.equivalenceKey !== 'string' || !candidate.equivalenceKey || typeof candidate.renderable !== 'boolean'
    || !['observable','isolation-only','source-only','unobservable'].includes(candidate.sourceStatus)
    || candidate.deformationScore !== null && (!Number.isFinite(candidate.deformationScore) || candidate.deformationScore < 0)
    || !Array.isArray(candidate.measurements)) throw new Error('FRAME_COVERAGE_CANDIDATE_INVALID');
  for (const key of ['potentialRequirementIds','requestedComponentIds','coveredComponentIds'] as const) {
    const items = candidate[key];
    if (items !== undefined && (!Array.isArray(items) || items.some((item) => typeof item !== 'string' || !item) || new Set(items).size !== items.length)) throw new Error('FRAME_COVERAGE_CANDIDATE_INVALID');
  }
  for (const measurement of candidate.measurements) {
    if (!measurement || typeof measurement !== 'object' || Array.isArray(measurement)
      || Object.keys(measurement).sort().join('\0') !== ['activeAttachmentUseRefs','blendMode','canvasClipped','contributionAlphaSum','edgePixels','requirementId','sourceAlphaSum','stateKey','status','viewKey','visibleRatio'].sort().join('\0')
      || !measurement.requirementId || !measurement.viewKey || !measurement.stateKey
      || !Array.isArray(measurement.activeAttachmentUseRefs) || measurement.activeAttachmentUseRefs.some((ref) => typeof ref !== 'string' || !ref) || new Set(measurement.activeAttachmentUseRefs).size !== measurement.activeAttachmentUseRefs.length
      || !['measured','unknown','invalid'].includes(measurement.status) || measurement.visibleRatio !== null && (!Number.isFinite(measurement.visibleRatio) || measurement.visibleRatio < 0 || measurement.visibleRatio > 1)
      || !Number.isFinite(measurement.sourceAlphaSum) || measurement.sourceAlphaSum < 0
      || measurement.contributionAlphaSum !== null && (!Number.isFinite(measurement.contributionAlphaSum) || measurement.contributionAlphaSum < 0 || measurement.contributionAlphaSum > measurement.sourceAlphaSum)
      || !Number.isSafeInteger(measurement.edgePixels) || measurement.edgePixels < 0 || typeof measurement.canvasClipped !== 'boolean'
      || !['normal','add','multiply','screen','unsupported'].includes(measurement.blendMode)
      || measurement.status === 'measured' && (measurement.visibleRatio === null || measurement.contributionAlphaSum === null)) throw new Error('FRAME_COVERAGE_MEASUREMENT_INVALID');
  }
}

export function compileFrameCoveragePlan(input: { requirements: FrameCoverageRequirement[]; candidates: FrameCoverageCandidate[]; minimumVisibleRatio: number }): FrameCoveragePlan {
  validate(input);
  const requirements = [...input.requirements].sort((a, b) => compareUnicodeCodePoints(a.requirementId, b.requirementId));
  const candidates = deduplicate(input.candidates, requirements, input.minimumVisibleRatio);
  const rejectedCoverage: FrameCoveragePlan['rejectedCoverage'] = [];
  const coverage = new Map<string, string[]>();
  for (const candidate of candidates) {
    const ids = requirements.flatMap((requirement) => {
      const decision = covers(candidate, requirement, input.minimumVisibleRatio);
      if (!decision.covered && candidate.measurements?.some((entry) => entry.requirementId === requirement.requirementId)) rejectedCoverage.push({ candidateId: candidate.candidateId, requirementId: requirement.requirementId, reasonCode: decision.reasonCode! });
      return decision.covered ? [requirement.requirementId] : [];
    });
    coverage.set(candidate.candidateId, ids);
  }
  const remaining = new Set(requirements.map((entry) => entry.requirementId));
  const selected: FrameCoverageCandidate[] = [];
  while (remaining.size) {
    const ranked = candidates.filter((entry) => !selected.includes(entry)).map((entry) => {
      const gain = (coverage.get(entry.candidateId) ?? []).filter((id) => remaining.has(id));
      const ratios = entry.measurements?.filter((item) => gain.includes(item.requirementId)).map((item) => item.visibleRatio ?? 0) ?? [];
      return { entry, gain, minimumRatio: ratios.length ? Math.min(...ratios) : 0 };
    }).filter((entry) => entry.gain.length).sort((left, right) => right.gain.length - left.gain.length || right.minimumRatio - left.minimumRatio || nullableScore(left.entry.deformationScore) - nullableScore(right.entry.deformationScore) || compareUnicodeCodePoints(left.entry.animation, right.entry.animation) || left.entry.timeMicros - right.entry.timeMicros || compareUnicodeCodePoints(left.entry.candidateId, right.entry.candidateId));
    if (!ranked.length) break;
    selected.push(ranked[0]!.entry);
    ranked[0]!.gain.forEach((id) => remaining.delete(id));
  }
  removeRedundant(selected, coverage, requirements.map((entry) => entry.requirementId));
  const responsibilities = selected.map((candidate) => {
    const requirementIds = (coverage.get(candidate.candidateId) ?? []).sort(compareUnicodeCodePoints);
    return { candidateId: candidate.candidateId, requirementIds, componentIds: [...new Set(requirements.filter((entry) => requirementIds.includes(entry.requirementId)).map((entry) => entry.componentId))].sort(compareUnicodeCodePoints) };
  }).sort((a, b) => compareUnicodeCodePoints(a.candidateId, b.candidateId));
  const coveredRequirementIds = [...new Set(responsibilities.flatMap((entry) => entry.requirementIds))].sort(compareUnicodeCodePoints);
  const uncoveredRequirementIds = requirements.map((entry) => entry.requirementId).filter((id) => !coveredRequirementIds.includes(id));
  const recaptureCandidateIds = [...input.candidates].filter((entry) => entry.captureRevision === null && entry.renderable && entry.sourceStatus === 'observable' && (entry.potentialRequirementIds?.some((id) => uncoveredRequirementIds.includes(id)) ?? false)).map((entry) => entry.candidateId).sort(compareUnicodeCodePoints);
  return { selectedCandidateIds: selected.map((entry) => entry.candidateId).sort(compareUnicodeCodePoints), coveredRequirementIds, uncoveredRequirementIds, recaptureCandidateIds, responsibilities, rejectedCoverage: rejectedCoverage.sort((a, b) => compareUnicodeCodePoints(`${a.candidateId}/${a.requirementId}`, `${b.candidateId}/${b.requirementId}`)), imageCount: selected.length };
}

function covers(candidate: FrameCoverageCandidate, requirement: FrameCoverageRequirement, minimumVisibleRatio: number): { covered: boolean; reasonCode: string | null } {
  if (!candidate.renderable) return { covered: false, reasonCode: 'FRAME_NOT_RENDERABLE' };
  if (candidate.captureRevision === null) return { covered: false, reasonCode: 'CAPTURE_MISSING' };
  if (candidate.sourceStatus !== 'observable') return { covered: false, reasonCode: 'FULL_FRAME_NOT_OBSERVABLE' };
  const measurement = candidate.measurements?.find((entry) => entry.requirementId === requirement.requirementId);
  if (!measurement) return { covered: false, reasonCode: 'MEASUREMENT_MISSING' };
  if (measurement.viewKey !== requirement.viewKey || measurement.stateKey !== requirement.stateKey) return { covered: false, reasonCode: 'VIEW_OR_STATE_MISMATCH' };
  if (!requirement.attachmentUseRefs.some((ref) => measurement.activeAttachmentUseRefs.includes(ref))) return { covered: false, reasonCode: 'ACTIVE_ATTACHMENT_MISMATCH' };
  if (measurement.status !== 'measured' || measurement.blendMode !== 'normal' || measurement.visibleRatio === null) return { covered: false, reasonCode: 'VISIBILITY_UNKNOWN' };
  if (measurement.sourceAlphaSum <= 0) return { covered: false, reasonCode: 'SOURCE_ALPHA_EMPTY' };
  if (measurement.canvasClipped || measurement.edgePixels > 0) return { covered: false, reasonCode: 'CANVAS_TRUNCATED' };
  if (measurement.visibleRatio < minimumVisibleRatio) return { covered: false, reasonCode: 'VISIBLE_RATIO_LOW' };
  return { covered: true, reasonCode: null };
}

function deduplicate(candidates: FrameCoverageCandidate[], requirements: FrameCoverageRequirement[], minimumVisibleRatio: number): FrameCoverageCandidate[] {
  const groups = new Map<string, FrameCoverageCandidate[]>();
  for (const candidate of candidates) {
    // Pixel equivalence does not establish equivalence of required view/state evidence.
    const covered = requirements.filter((entry) => covers(candidate, entry, minimumVisibleRatio).covered).map((entry) => entry.requirementId).sort(compareUnicodeCodePoints);
    const key = JSON.stringify([candidate.equivalenceKey, covered]);
    groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }
  return [...groups.values()].map((group) => [...group].sort((left, right) => {
    const leftCoverage = requirements.filter((entry) => covers(left, entry, minimumVisibleRatio).covered).length;
    const rightCoverage = requirements.filter((entry) => covers(right, entry, minimumVisibleRatio).covered).length;
    return rightCoverage - leftCoverage || nullableScore(left.deformationScore) - nullableScore(right.deformationScore) || compareUnicodeCodePoints(left.animation, right.animation) || left.timeMicros - right.timeMicros || compareUnicodeCodePoints(left.candidateId, right.candidateId);
  })[0]!).sort((a, b) => compareUnicodeCodePoints(a.candidateId, b.candidateId));
}

function removeRedundant(selected: FrameCoverageCandidate[], coverage: Map<string, string[]>, requirementIds: string[]): void {
  for (let index = selected.length - 1; index >= 0; index -= 1) {
    const without = selected.filter((_, candidateIndex) => candidateIndex !== index);
    const covered = new Set(without.flatMap((entry) => coverage.get(entry.candidateId) ?? []));
    if (requirementIds.every((id) => covered.has(id))) selected.splice(index, 1);
  }
}

function validate(input: { requirements: FrameCoverageRequirement[]; candidates: FrameCoverageCandidate[]; minimumVisibleRatio: number }): void {
  if (!(input.minimumVisibleRatio > 0 && input.minimumVisibleRatio <= 1)) throw new Error('FRAME_COVERAGE_THRESHOLD_INVALID');
  if (!input.requirements.length || new Set(input.requirements.map((entry) => entry.requirementId)).size !== input.requirements.length || new Set(input.candidates.map((entry) => entry.candidateId)).size !== input.candidates.length) throw new Error('FRAME_COVERAGE_IDENTITY_INVALID');
  for (const requirement of input.requirements) if (!requirement.attachmentUseRefs.length || new Set(requirement.attachmentUseRefs).size !== requirement.attachmentUseRefs.length) throw new Error('FRAME_COVERAGE_REQUIREMENT_INVALID');
  for (const candidate of input.candidates) {
    assertFrameCoverageCandidate(candidate);
    const measurements = candidate.measurements ?? [];
    if (!Number.isSafeInteger(candidate.timeMicros) || candidate.timeMicros < 0 || new Set(measurements.map((entry) => entry.requirementId)).size !== measurements.length || measurements.some((entry) => entry.visibleRatio !== null && (entry.visibleRatio < 0 || entry.visibleRatio > 1))) throw new Error('FRAME_COVERAGE_CANDIDATE_INVALID');
  }
}

function nullableScore(value: number | null): number { return value === null ? Number.POSITIVE_INFINITY : value; }
