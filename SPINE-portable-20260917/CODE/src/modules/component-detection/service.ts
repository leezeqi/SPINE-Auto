import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseNormalizedProductionImage, type NormalizedProductionImage } from '../image-processing/normalizedProductionImage.ts';
import { parseVerifiedMaskRevision, type MaskRevision } from '../background-removal/contracts.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { boundsOverlap, countVisibleInBounds, detectConnectedRegions, type DetectionBounds } from './algorithm.ts';
import { detectionError, parseComponentDetectionRevision, type CandidateRegion, type ComponentDetectionRevision } from './contracts.ts';
export class ComponentDetectionService {
    readonly kernel: WorkspaceKernel;
    constructor(kernel: WorkspaceKernel) { this.kernel = kernel; }
    detect(input: {
        profile: TemplateProductionProfile;
        normalizedImage: NormalizedProductionImage;
        mask: MaskRevision;
        componentIds: string[];
        mode: 'fixed-grid' | 'connected-components' | 'frame-guided';
        cells?: Array<{ componentId: string; bounds: DetectionBounds; ruleId: string }>;
        guided?: Array<{
            componentId: string;
            status: 'extracted' | 'insufficient-evidence' | 'unsupported-mesh';
            bounds: DetectionBounds | null;
            pixelCount: number;
            maskSha256: string | null;
            evidenceRefs: string[];
            diagnosticCodes: string[];
        }>;
        now?: string;
    }) {
        const profile = parseTemplateProductionProfile(input.profile), image = parseNormalizedProductionImage(input.normalizedImage), mask = parseVerifiedMaskRevision(input.mask);
        this.assertInputs(profile, image, mask);
        const expected = [...new Set(input.componentIds)].sort(compareUnicodeCodePoints);
        if (expected.length !== input.componentIds.length || expected.join('\0') !== input.componentIds.join('\0') || expected.some((id) => !profile.deliveryComponents.some((entry) => entry.componentId === id))) throw detectionError('DETECTION_EXPECTED_COMPONENT_INVALID');
        const maskBytes = this.kernel.readPinnedArtifact(mask.maskArtifact);
        const diagnosticsByComponent = new Map<string, string[]>();
        let candidates: CandidateRegion[] = [];
        if (input.mode === 'fixed-grid') {
            const cells = input.cells ?? [];
            if (input.guided?.length || new Set(cells.map((entry) => entry.componentId)).size !== cells.length || cells.some((entry) => !expected.includes(entry.componentId))) throw detectionError('DETECTION_GRID_COMPONENT_INVALID');
            candidates = cells.map((cell) => candidate('fixed-cell', cell.componentId, countVisibleInBounds(maskBytes, cell.bounds), [cell.ruleId, `profile:${profile.profileRevision}`, mask.maskArtifact.artifactRef]));
        } else if (input.mode === 'frame-guided') {
            const guided = input.guided ?? [];
            if (input.cells?.length || guided.length !== expected.length || new Set(guided.map((entry) => entry.componentId)).size !== guided.length || guided.some((entry) => !expected.includes(entry.componentId))) throw detectionError('DETECTION_GUIDED_COMPONENT_INVALID');
            for (const entry of guided) {
                diagnosticsByComponent.set(entry.componentId, [...new Set(entry.diagnosticCodes)].sort(compareUnicodeCodePoints));
                if (entry.status !== 'extracted') continue;
                if (!entry.bounds || !entry.maskSha256 || entry.pixelCount < 1) throw detectionError('DETECTION_GUIDED_EVIDENCE_INVALID');
                candidates.push(candidate('frame-guided', entry.componentId, { bounds: entry.bounds, pixelCount: entry.pixelCount, touchesCanvasEdge: false, fillPermille: Math.round(entry.pixelCount * 1000 / (entry.bounds.width * entry.bounds.height)) }, [...entry.evidenceRefs, `mask:${entry.maskSha256}`]));
            }
        } else {
            if (input.cells?.length || input.guided?.length) throw detectionError('DETECTION_CONNECTED_CELLS_FORBIDDEN');
            candidates = detectConnectedRegions(maskBytes).map((region) => candidate('connected-suggestion', null, region, [`source:moonrailgun-sprite-splitter:sha256-95cfbf695be207bff0a87eaeaac3903af370c5bf4418754511a0c426aa5cf3f8`, mask.maskArtifact.artifactRef]));
        }
        candidates = withOverlaps(candidates).sort((a, b) => compareUnicodeCodePoints(a.candidateId, b.candidateId));
        const states = expected.map((componentId) => {
            const component = profile.deliveryComponents.find((entry) => entry.componentId === componentId)!;
            const assigned = candidates.filter((entry) => entry.componentId === componentId);
            const suggestions = input.mode === 'connected-components' ? candidates : assigned;
            const usable = suggestions.filter((entry) => entry.pixelCount > 0);
            let status: 'auto-selected' | 'needs-choice' | 'missing' = 'missing', selectedCandidateId: string | null = null;
            if (input.mode !== 'connected-components' && usable.length === 1) { status = 'auto-selected'; selectedCandidateId = usable[0]!.candidateId; }
            else if (usable.length > 0) status = 'needs-choice';
            const diagnostics = [...new Set([...(usable.length === 0 ? ['DETECTION_CANDIDATE_MISSING'] : usable.length > 1 ? ['DETECTION_MULTIPLE_CANDIDATES'] : []), ...(suggestions.some((entry) => entry.overlapCandidateIds.length) ? ['DETECTION_CANDIDATE_OVERLAP'] : []), ...(suggestions.some((entry) => entry.confidence === 'low') ? ['DETECTION_LOW_CONFIDENCE'] : []), ...(diagnosticsByComponent.get(componentId) ?? [])])].sort(compareUnicodeCodePoints);
            return { componentId, lane: component.lane, pixelOwnerId: component.pixelOwnerId, candidateIds: suggestions.map((entry) => entry.candidateId).sort(compareUnicodeCodePoints), status, selectedCandidateId, userActionId: null, diagnosticCodes: diagnostics };
        });
        const current = this.readCurrent(image.draftId, image.taskId);
        const core = { schemaVersion: 'component-detection-revision-1' as const, detectionId: detectionId(image.draftId, image.taskId), parentRevision: current?.revision ?? null, draftId: image.draftId, planRevision: image.planRevision, taskId: image.taskId, inputHeads: { profileRevision: profile.profileRevision, normalizedImageRevision: image.revision, maskRevision: mask.revision }, mode: input.mode, expectedComponentIds: expected, candidates, componentStates: states, technical: { contentGateApplied: false as const, blocksProgress: false as const }, createdAt: validTime(input.now) };
        const revision = parseComponentDetectionRevision({ ...core, revision: workspaceHash(core) });
        if (current && sameDetection(current, revision)) return current;
        return this.commit(revision, input.now);
    }
    select(input: {
        draftId: string;
        taskId: string;
        componentId: string;
        candidateId: string;
        expectedRevision: string;
        userActionId: string;
        now?: string;
    }) { if (!input.userActionId)
        throw detectionError('DETECTION_USER_ACTION_REQUIRED'); return this.update(input.draftId, input.taskId, input.expectedRevision, input.now, (current) => { const state = current.componentStates.find((entry) => entry.componentId === input.componentId); if (!state)
        throw detectionError('DETECTION_COMPONENT_UNKNOWN'); if (!state.candidateIds.includes(input.candidateId))
        throw detectionError('DETECTION_CANDIDATE_NOT_OFFERED'); const ownerConflict = current.componentStates.find((entry) => entry.componentId !== state.componentId && entry.selectedCandidateId === input.candidateId && entry.pixelOwnerId !== state.pixelOwnerId); if (ownerConflict)
        throw detectionError('DETECTION_PIXEL_OWNER_CONFLICT'); state.status = 'user-selected'; state.selectedCandidateId = input.candidateId; state.userActionId = input.userActionId; return current; }); }
    skip(input: {
        draftId: string;
        taskId: string;
        componentId: string;
        expectedRevision: string;
        userActionId: string;
        now?: string;
    }) { if (!input.userActionId)
        throw detectionError('DETECTION_USER_ACTION_REQUIRED'); return this.update(input.draftId, input.taskId, input.expectedRevision, input.now, (current) => { const state = current.componentStates.find((entry) => entry.componentId === input.componentId); if (!state)
        throw detectionError('DETECTION_COMPONENT_UNKNOWN'); state.status = 'skipped'; state.selectedCandidateId = null; state.userActionId = input.userActionId; return current; }); }
    keepWhole(input: {
        draftId: string;
        taskId: string;
        componentId: string;
        expectedRevision: string;
        userActionId: string;
        now?: string;
    }) { if (!input.userActionId)
        throw detectionError('DETECTION_USER_ACTION_REQUIRED'); return this.update(input.draftId, input.taskId, input.expectedRevision, input.now, (current) => { const state = current.componentStates.find((entry) => entry.componentId === input.componentId); if (!state)
        throw detectionError('DETECTION_COMPONENT_UNKNOWN'); state.status = 'skipped'; state.selectedCandidateId = null; state.userActionId = input.userActionId; state.diagnosticCodes = [...new Set([...state.diagnosticCodes, 'DETECTION_WHOLE_IMAGE_KEPT'])].sort(compareUnicodeCodePoints); return current; }); }
    readCurrent(draftId: string, taskId: string) { const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ComponentDetectionRevision', entityId: detectionId(draftId, taskId), scopeId: draftId }); return record ? parseComponentDetectionRevision(record.payload) : null; }
    listHistory(draftId: string, taskId: string) { const entityId = detectionId(draftId, taskId), snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId)); return (snapshot.index?.recordRefs ?? []).filter((entry) => entry.entityType === 'ComponentDetectionRevision' && entry.entityId === entityId).map((entry) => parseComponentDetectionRevision(this.kernel.readRecord(entry).payload)).sort((left, right) => compareUnicodeCodePoints(left.createdAt, right.createdAt)); }
    private update(draftId: string, taskId: string, expectedRevision: string, now: string | undefined, mutate: (value: ComponentDetectionRevision) => ComponentDetectionRevision) { const current = this.readCurrent(draftId, taskId); if (!current || current.revision !== expectedRevision)
        throw detectionError('DETECTION_HEAD_CONFLICT'); const next = mutate(structuredClone(current)); next.parentRevision = current.revision; next.createdAt = validTime(now); delete (next as Partial<ComponentDetectionRevision>).revision; return this.commit(parseComponentDetectionRevision({ ...next, revision: workspaceHash(next) }), now); }
    private commit(value: ComponentDetectionRevision, now?: string) { commitRoleProductionRecord(this.kernel, { commandId: `component-detection-${value.revision.slice(7, 39)}`, entityType: 'ComponentDetectionRevision', entityId: value.detectionId, scopeId: value.draftId, payload: value, now }); return value; }
    private assertInputs(profile: TemplateProductionProfile, image: NormalizedProductionImage, mask: MaskRevision) { const profileRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'TemplateProductionProfile', entityId: templateProductionProfileEntityId(profile.templateId), scopeId: templateProductionProfileScopeId(profile.templateId) }); if (!profileRecord || parseTemplateProductionProfile(profileRecord.payload).profileRevision !== profile.profileRevision)
        throw detectionError('DETECTION_PROFILE_STALE'); const imageRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'NormalizedProductionImage', entityId: image.normalizedImageId, scopeId: image.draftId }); const maskRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'MaskRevision', entityId: mask.maskId, scopeId: mask.draftId }); if (!imageRecord || canonicalJson(parseNormalizedProductionImage(imageRecord.payload)) !== canonicalJson(image) || !maskRecord || canonicalJson(parseVerifiedMaskRevision(maskRecord.payload)) !== canonicalJson(mask) || mask.inputHead.normalizedImageRevision !== image.revision)
        throw detectionError('DETECTION_INPUT_HEAD_STALE'); }
}
function candidate(source: CandidateRegion['source'], componentId: string | null, region: {
    bounds: DetectionBounds;
    pixelCount: number;
    touchesCanvasEdge: boolean;
    fillPermille: number;
}, evidenceRefs: string[]): CandidateRegion { const core = { source, componentId, bounds: region.bounds, pixelCount: region.pixelCount }; return { candidateId: workspaceHash(core), ...core, confidence: region.pixelCount === 0 || region.fillPermille < 150 ? 'low' : region.touchesCanvasEdge ? 'medium' : 'high', evidenceRefs: [...new Set(evidenceRefs)].sort(compareUnicodeCodePoints), overlapCandidateIds: [] }; }
function withOverlaps(values: CandidateRegion[]) { return values.map((value) => ({ ...value, overlapCandidateIds: values.filter((other) => other.candidateId !== value.candidateId && boundsOverlap(value.bounds, other.bounds)).map((entry) => entry.candidateId).sort(compareUnicodeCodePoints) })); }
function detectionId(draftId: string, taskId: string) { return `component-detection-${workspaceHash([draftId, taskId]).slice(7, 47)}`; }
export const componentDetectionProfileEntityId = templateProductionProfileEntityId;
export const componentDetectionProfileScopeId = templateProductionProfileScopeId;
function sameDetection(a: ComponentDetectionRevision, b: ComponentDetectionRevision) { const clean = (v: ComponentDetectionRevision) => { const { revision, parentRevision, createdAt, ...rest } = v; return rest; }; return canonicalJson(clean(a)) === canonicalJson(clean(b)); }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time)))
    throw detectionError('DETECTION_TIME_INVALID'); return new Date(time).toISOString(); }
