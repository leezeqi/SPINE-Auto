import { arrayOf, bool, enumeration, exactKeys, finite, hash, integer, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import { quantizeMatrix, type AffineMatrix } from './matrix.ts';
export type SpatialRegistrationRevision = {
    schemaVersion: 'spatial-registration-revision-1';
    registrationId: string;
    revision: string;
    parentRevision: string | null;
    draftId: string;
    planRevision: string;
    taskId: string;
    componentId: string;
    candidateId: string;
    inputHeads: {
        detectionRevision: string;
        profileRevision: string;
        framePresetId: string;
        frameRenderHash: string;
    };
    sourceSpace: string;
    targetSpace: string;
    transformType: 'affine-2d';
    forward: AffineMatrix | null;
    inverse: AffineMatrix | null;
    residual: {
        rmsePx: number;
        maxErrorPx: number;
        controlPointCount: number;
        thresholdRef: string;
        thresholdPx: number;
    } | null;
    decision: 'usable' | 'manual-required' | 'blocked-dynamic-mesh';
    maskReuseAllowed: boolean;
    algorithm: {
        id: 'bounds-affine-registration-v1' | 'user-affine-registration-v1';
        version: '1.0.0';
        quantum: 0.000001;
    };
    userActionId: string | null;
    previewEvidenceRefs: string[];
    technical: {
        contentGateApplied: false;
        blocksProgress: false;
    };
    createdAt: string;
};
export function parseSpatialRegistrationRevision(value: unknown, path = '$'): SpatialRegistrationRevision { const s = record(value, path); schema(s, 'spatial-registration-revision-1', path); exactKeys(s, ['schemaVersion', 'registrationId', 'revision', 'parentRevision', 'draftId', 'planRevision', 'taskId', 'componentId', 'candidateId', 'inputHeads', 'sourceSpace', 'targetSpace', 'transformType', 'forward', 'inverse', 'residual', 'decision', 'maskReuseAllowed', 'algorithm', 'userActionId', 'previewEvidenceRefs', 'technical', 'createdAt'], path); const heads = record(s.inputHeads, `${path}.inputHeads`); exactKeys(heads, ['detectionRevision', 'profileRevision', 'framePresetId', 'frameRenderHash'], `${path}.inputHeads`); const decision = enumeration(s.decision, ['usable', 'manual-required', 'blocked-dynamic-mesh'] as const, `${path}.decision`), forward = s.forward === null ? null : matrix(s.forward, `${path}.forward`), inverse = s.inverse === null ? null : matrix(s.inverse, `${path}.inverse`), residual = s.residual === null ? null : parseResidual(s.residual, `${path}.residual`), allowed = bool(s.maskReuseAllowed, `${path}.maskReuseAllowed`), action = s.userActionId === null ? null : text(s.userActionId, `${path}.userActionId`), complete = forward !== null && inverse !== null && residual !== null; if ((decision === 'usable' && !complete) || (decision === 'manual-required' && (!complete || allowed)) || (decision === 'blocked-dynamic-mesh' && (complete || allowed)) || (action !== null) != (s.algorithm && record(s.algorithm, `${path}.algorithm`).id === 'user-affine-registration-v1'))
    throw registrationError('REGISTRATION_DECISION_FIELDS_INVALID'); if (complete && !matricesAreInverse(forward!, inverse!))
    throw registrationError('REGISTRATION_INVERSE_MISMATCH'); const algorithm = record(s.algorithm, `${path}.algorithm`); exactKeys(algorithm, ['id', 'version', 'quantum'], `${path}.algorithm`); if (algorithm.quantum !== 0.000001)
    throw registrationError('REGISTRATION_QUANTUM_INVALID'); const technical = record(s.technical, `${path}.technical`); exactKeys(technical, ['contentGateApplied', 'blocksProgress'], `${path}.technical`); if (technical.contentGateApplied !== false || technical.blocksProgress !== false)
    throw registrationError('REGISTRATION_CONTENT_GATE_FORBIDDEN'); const refs = arrayOf(s.previewEvidenceRefs, `${path}.previewEvidenceRefs`, (entry, entryPath) => text(entry, entryPath)); if (refs.join('\0') !== [...new Set(refs)].sort().join('\0'))
    throw registrationError('REGISTRATION_EVIDENCE_ORDER_INVALID'); const parsed: SpatialRegistrationRevision = { schemaVersion: 'spatial-registration-revision-1', registrationId: text(s.registrationId, `${path}.registrationId`), revision: hash(s.revision, `${path}.revision`), parentRevision: s.parentRevision === null ? null : hash(s.parentRevision, `${path}.parentRevision`), draftId: text(s.draftId, `${path}.draftId`), planRevision: hash(s.planRevision, `${path}.planRevision`), taskId: text(s.taskId, `${path}.taskId`), componentId: text(s.componentId, `${path}.componentId`), candidateId: hash(s.candidateId, `${path}.candidateId`), inputHeads: { detectionRevision: hash(heads.detectionRevision, `${path}.inputHeads.detectionRevision`), profileRevision: hash(heads.profileRevision, `${path}.inputHeads.profileRevision`), framePresetId: text(heads.framePresetId, `${path}.inputHeads.framePresetId`), frameRenderHash: hash(heads.frameRenderHash, `${path}.inputHeads.frameRenderHash`) }, sourceSpace: text(s.sourceSpace, `${path}.sourceSpace`), targetSpace: text(s.targetSpace, `${path}.targetSpace`), transformType: enumeration(s.transformType, ['affine-2d'] as const, `${path}.transformType`), forward, inverse, residual, decision, maskReuseAllowed: allowed, algorithm: { id: enumeration(algorithm.id, ['bounds-affine-registration-v1', 'user-affine-registration-v1'] as const, `${path}.algorithm.id`), version: enumeration(algorithm.version, ['1.0.0'] as const, `${path}.algorithm.version`), quantum: 0.000001 }, userActionId: action, previewEvidenceRefs: refs, technical: { contentGateApplied: false, blocksProgress: false }, createdAt: isoUtc(s.createdAt, `${path}.createdAt`) }; const { revision, ...core } = parsed; if (revision !== workspaceHash(core))
    throw registrationError('REGISTRATION_REVISION_INVALID'); return parsed; }
function matrix(value: unknown, path: string) { const s = record(value, path); exactKeys(s, ['a', 'b', 'c', 'd', 'tx', 'ty'], path); return quantizeMatrix({ a: finite(s.a, `${path}.a`), b: finite(s.b, `${path}.b`), c: finite(s.c, `${path}.c`), d: finite(s.d, `${path}.d`), tx: finite(s.tx, `${path}.tx`), ty: finite(s.ty, `${path}.ty`) }); }
function parseResidual(value: unknown, path: string) { const s = record(value, path); exactKeys(s, ['rmsePx', 'maxErrorPx', 'controlPointCount', 'thresholdRef', 'thresholdPx'], path); const parsed={ rmsePx: finite(s.rmsePx, `${path}.rmsePx`), maxErrorPx: finite(s.maxErrorPx, `${path}.maxErrorPx`), controlPointCount: integer(s.controlPointCount, `${path}.controlPointCount`, 2), thresholdRef: text(s.thresholdRef, `${path}.thresholdRef`), thresholdPx: finite(s.thresholdPx, `${path}.thresholdPx`) };if(parsed.rmsePx<0||parsed.maxErrorPx<parsed.rmsePx||parsed.thresholdPx<0)throw registrationError('REGISTRATION_RESIDUAL_INVALID');return parsed; }
function matricesAreInverse(forward:AffineMatrix,inverse:AffineMatrix){const values=[forward.a*inverse.a+forward.c*inverse.b,forward.b*inverse.a+forward.d*inverse.b,forward.a*inverse.c+forward.c*inverse.d,forward.b*inverse.c+forward.d*inverse.d,forward.a*inverse.tx+forward.c*inverse.ty+forward.tx,forward.b*inverse.tx+forward.d*inverse.ty+forward.ty],expected=[1,0,0,1,0,0];return values.every((value,index)=>Math.abs(value-expected[index]!)<=0.00002);}
export function registrationError(code: string): Error & {
    code: string;
} { return Object.assign(new Error(code), { code }); }
