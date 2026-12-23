import { canonicalJson } from '../contracts/canonical.ts';
import { parseComponentDetectionRevision, type ComponentDetectionRevision } from '../component-detection/contracts.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { parseRegistrationEvidence } from '../role-production/contracts/production.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { registrationError, parseSpatialRegistrationRevision, type SpatialRegistrationRevision } from './contracts.ts';
import { assertBoundsWithinCanvas, fitBoundsTransform, invertMatrix, quantizeMatrix, residualMetrics, transformPoint, type AffineMatrix, type RegistrationBounds, type RegistrationPoint } from './matrix.ts';
export class SpatialRegistrationService {
    readonly kernel: WorkspaceKernel;
    constructor(kernel: WorkspaceKernel) { this.kernel = kernel; }
    auto(input: {
        profile: TemplateProductionProfile;
        detection: ComponentDetectionRevision;
        componentId: string;
        framePresetId: string;
        templateBounds: RegistrationBounds;
        targetCanvas: {
            width: number;
            height: number;
        };
        rotationDegrees?: number;
        flipX?: boolean;
        flipY?: boolean;
        controlPoints?: Array<{
            source: RegistrationPoint;
            target: RegistrationPoint;
        }>;
        thresholdPx: number;
        thresholdRef: string;
        componentKind: 'planar' | 'dynamic-mesh';
        maskReuseAllowed?: boolean;
        frameEvidence?: {
            framePresetId: string;
            frameRenderHash: string;
            targetComponentIds: string[];
        };
        now?: string;
    }) { const profile = parseTemplateProductionProfile(input.profile), detection = parseComponentDetectionRevision(input.detection), resolved = this.resolve(profile, detection, input.componentId, input.framePresetId, input.frameEvidence); if (input.componentKind === 'dynamic-mesh')
        return this.commitRevision(this.core(profile, detection, resolved, input, { forward: null, inverse: null, residual: null, decision: 'blocked-dynamic-mesh', maskReuseAllowed: false, algorithm: { id: 'bounds-affine-registration-v1' as const, version: '1.0.0' as const, quantum: 0.000001 as const }, userActionId: null }), input.now); assertBoundsWithinCanvas(resolved.candidate.bounds, input.targetCanvas); const forward = fitBoundsTransform(input.templateBounds, resolved.candidate.bounds, { rotationDegrees: input.rotationDegrees ?? 0, flipX: input.flipX ?? false, flipY: input.flipY ?? false }), inverse = invertMatrix(forward), pairs = input.controlPoints ?? boundsPairs(input.templateBounds, resolved.candidate.bounds), metrics = residualMetrics(forward, pairs); if (!Number.isFinite(input.thresholdPx) || input.thresholdPx < 0 || !input.thresholdRef)
        throw registrationError('REGISTRATION_THRESHOLD_INVALID'); const decision = metrics.rmsePx <= input.thresholdPx ? 'usable' : 'manual-required'; const core = this.core(profile, detection, resolved, input, { forward, inverse, residual: { ...metrics, thresholdRef: input.thresholdRef, thresholdPx: input.thresholdPx }, decision, maskReuseAllowed: decision === 'usable' && (input.maskReuseAllowed ?? true), algorithm: { id: 'bounds-affine-registration-v1' as const, version: '1.0.0' as const, quantum: 0.000001 as const }, userActionId: null }); return this.commitRevision(core, input.now); }
    manual(input: {
        profile: TemplateProductionProfile;
        detection: ComponentDetectionRevision;
        componentId: string;
        framePresetId: string;
        forward: AffineMatrix;
        controlPoints: Array<{
            source: RegistrationPoint;
            target: RegistrationPoint;
        }>;
        thresholdPx: number;
        thresholdRef: string;
        userActionId: string;
        profileStrategy: 'manual' | 'planar';
        componentKind: 'planar' | 'dynamic-mesh';
        now?: string;
    }) { if (!input.userActionId)
        throw registrationError('REGISTRATION_USER_ACTION_REQUIRED'); if (input.componentKind === 'dynamic-mesh' && input.profileStrategy !== 'manual')
        throw registrationError('REGISTRATION_DYNAMIC_MESH_STRATEGY_REQUIRED'); const profile = parseTemplateProductionProfile(input.profile), detection = parseComponentDetectionRevision(input.detection), resolved = this.resolve(profile, detection, input.componentId, input.framePresetId), forward = quantizeMatrix(input.forward), inverse = invertMatrix(forward), metrics = residualMetrics(forward, input.controlPoints); if (!Number.isFinite(input.thresholdPx) || input.thresholdPx < 0 || !input.thresholdRef)
        throw registrationError('REGISTRATION_THRESHOLD_INVALID'); const decision = metrics.rmsePx <= input.thresholdPx ? 'usable' : 'manual-required'; const core = this.core(profile, detection, resolved, input, { forward, inverse, residual: { ...metrics, thresholdRef: input.thresholdRef, thresholdPx: input.thresholdPx }, decision, maskReuseAllowed: decision === 'usable', algorithm: { id: 'user-affine-registration-v1' as const, version: '1.0.0' as const, quantum: 0.000001 as const }, userActionId: input.userActionId }); return this.commitRevision(core, input.now); }
    readCurrent(draftId: string, taskId: string, componentId: string) { const id = registrationId(draftId, taskId, componentId), record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'SpatialRegistrationRevision', entityId: id, scopeId: draftId }); return record ? parseSpatialRegistrationRevision(record.payload) : null; }
    private resolve(profile: TemplateProductionProfile, detection: ComponentDetectionRevision, componentId: string, framePresetId: string, frameEvidence?: { framePresetId: string; frameRenderHash: string; targetComponentIds: string[] }) { this.assertHeads(profile, detection); const state = detection.componentStates.find((entry) => entry.componentId === componentId), candidate = state?.selectedCandidateId ? detection.candidates.find((entry) => entry.candidateId === state.selectedCandidateId) : null, profileFrame = profile.framePresets.find((entry) => entry.framePresetId === framePresetId), frame = frameEvidence ? { framePresetId: frameEvidence.framePresetId, renderHash: frameEvidence.frameRenderHash, targetComponentIds: frameEvidence.targetComponentIds } : profileFrame; if (!state || !candidate)
        throw registrationError('REGISTRATION_SELECTED_CANDIDATE_REQUIRED'); if (!frame || frame.framePresetId !== framePresetId || !frame.targetComponentIds.includes(componentId))
        throw registrationError('REGISTRATION_FRAME_PRESET_INVALID'); return { state, candidate, frame }; }
    private core(profile: TemplateProductionProfile, detection: ComponentDetectionRevision, resolved: any, input: any, fields: any) { const current = this.readCurrent(detection.draftId, detection.taskId, input.componentId); return { schemaVersion: 'spatial-registration-revision-1' as const, registrationId: registrationId(detection.draftId, detection.taskId, input.componentId), parentRevision: current?.revision ?? null, draftId: detection.draftId, planRevision: detection.planRevision, taskId: detection.taskId, componentId: input.componentId, candidateId: resolved.candidate.candidateId, inputHeads: { detectionRevision: detection.revision, profileRevision: profile.profileRevision, framePresetId: resolved.frame.framePresetId, frameRenderHash: resolved.frame.renderHash }, sourceSpace: `template:${profile.templateId}:${resolved.frame.framePresetId}`, targetSpace: `production-image:${detection.taskId}`, transformType: 'affine-2d' as const, ...fields, previewEvidenceRefs: [`candidate:${resolved.candidate.candidateId}`, `frame-render:${resolved.frame.renderHash}`].sort(), technical: { contentGateApplied: false as const, blocksProgress: false as const }, createdAt: validTime(input.now) }; }
    private commitRevision(core: any, now?: string) { core.createdAt = validTime(now ?? core.createdAt); const revision = parseSpatialRegistrationRevision({ ...core, revision: workspaceHash(core) }), current = this.readCurrent(revision.draftId, revision.taskId, revision.componentId); if (current && sameRegistration(current, revision))
        return current; return this.commit(revision, now); }
    private commit(value: SpatialRegistrationRevision, now?: string) { commitRoleProductionRecord(this.kernel, { commandId: `spatial-registration-${value.revision.slice(7, 39)}`, entityType: 'SpatialRegistrationRevision', entityId: value.registrationId, scopeId: value.draftId, payload: value, now }); if (value.forward && value.residual) {
        const evidence = parseRegistrationEvidence({ schemaVersion: 'registration-evidence-1', registrationId: value.registrationId, sourceCoordinateSpace: value.sourceSpace, targetCoordinateSpace: value.targetSpace, transform: value.forward, residualMetrics: [{ metricId: 'max-error', value: value.residual.maxErrorPx, unit: 'px' }, { metricId: 'rmse', value: value.residual.rmsePx, unit: 'px' }], algorithmVersion: `${value.algorithm.id}@${value.algorithm.version}`, fixtureRefs: value.previewEvidenceRefs, decision: value.decision === 'usable' ? 'usable' : 'manual-required', maskScopeComponentIds: value.decision === 'usable' && value.maskReuseAllowed ? [value.componentId] : [] });
        commitRoleProductionRecord(this.kernel, { commandId: `registration-evidence-${value.revision.slice(7, 39)}`, entityType: 'RegistrationEvidence', entityId: value.registrationId, scopeId: value.draftId, payload: evidence, now });
    } return value; }
    private assertHeads(profile: TemplateProductionProfile, detection: ComponentDetectionRevision) { const profileRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'TemplateProductionProfile', entityId: templateProductionProfileEntityId(profile.templateId), scopeId: templateProductionProfileScopeId(profile.templateId) }), detectionRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ComponentDetectionRevision', entityId: detection.detectionId, scopeId: detection.draftId }); if (!profileRecord || parseTemplateProductionProfile(profileRecord.payload).profileRevision !== profile.profileRevision || !detectionRecord || canonicalJson(parseComponentDetectionRevision(detectionRecord.payload)) !== canonicalJson(detection))
        throw registrationError('REGISTRATION_INPUT_HEAD_STALE'); }
}
function boundsPairs(source: RegistrationBounds, target: RegistrationBounds) { return [[source.x, source.y, target.x, target.y], [source.x + source.width, source.y, target.x + target.width, target.y], [source.x, source.y + source.height, target.x, target.y + target.height], [source.x + source.width, source.y + source.height, target.x + target.width, target.y + target.height]].map(([sx, sy, tx, ty]) => ({ source: { x: sx!, y: sy! }, target: { x: tx!, y: ty! } })); }
function registrationId(draftId: string, taskId: string, componentId: string) { return `spatial-registration-${workspaceHash([draftId, taskId, componentId]).slice(7, 47)}`; }
function sameRegistration(a: SpatialRegistrationRevision, b: SpatialRegistrationRevision) { const clean = (v: SpatialRegistrationRevision) => { const { revision, parentRevision, createdAt, ...rest } = v; return rest; }; return canonicalJson(clean(a)) === canonicalJson(clean(b)); }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time)))
    throw registrationError('REGISTRATION_TIME_INVALID'); return new Date(time).toISOString(); }
