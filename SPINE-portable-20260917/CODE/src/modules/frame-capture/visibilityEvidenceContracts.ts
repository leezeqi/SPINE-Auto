import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, nullableText, record, schema, text } from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import { VISIBILITY_CONTRIBUTION_ALGORITHM, type ContributionBlendMode } from './visibilityContributionMath.ts';

export type FrameVisibilityLayerEvidence = {
  slotIndex: number;
  drawIndex: number;
  activeAttachmentRef: string | null;
  blendMode: ContributionBlendMode;
  status: 'measured' | 'unknown' | 'invalid';
  visibleRatio: number | null;
  sourceAlphaSum: number;
  contributionAlphaSum: number | null;
  alphaPixels: number;
  edgePixels: number;
  reasonCode: string | null;
};

export type ProjectFrameVisibilityEvidence = {
  schemaVersion: 'project-frame-visibility-evidence-1';
  evidenceId: string;
  revision: string;
  projectId: string;
  profileRevision: string;
  framePresetId: string;
  captureRevision: string;
  captureSpecHash: string;
  algorithmVersion: typeof VISIBILITY_CONTRIBUTION_ALGORITHM;
  layers: FrameVisibilityLayerEvidence[];
  requestedComponentIds: string[];
  coveredComponentIds: string[];
  createdAt: string;
};

export function frameVisibilityEvidenceId(projectId: string, captureRevision: string): string { return `frame-visibility-${workspaceHash([projectId, captureRevision]).slice(7, 47)}`; }

export function parseProjectFrameVisibilityEvidence(value: unknown, path = '$'): ProjectFrameVisibilityEvidence {
  const source = record(value, path); schema(source, 'project-frame-visibility-evidence-1', path);
  exactKeys(source, ['schemaVersion','evidenceId','revision','projectId','profileRevision','framePresetId','captureRevision','captureSpecHash','algorithmVersion','layers','requestedComponentIds','coveredComponentIds','createdAt'], path);
  const layers = arrayOf(source.layers, `${path}.layers`, parseLayer);
  if (!layers.length || layers.some((entry, index) => entry.drawIndex !== index) || new Set(layers.map((entry) => entry.slotIndex)).size !== layers.length) throw evidenceError('FRAME_VISIBILITY_LAYER_ORDER_INVALID');
  const parsed: ProjectFrameVisibilityEvidence = {
    schemaVersion: 'project-frame-visibility-evidence-1', evidenceId: text(source.evidenceId, `${path}.evidenceId`), revision: hash(source.revision, `${path}.revision`), projectId: text(source.projectId, `${path}.projectId`), profileRevision: hash(source.profileRevision, `${path}.profileRevision`), framePresetId: text(source.framePresetId, `${path}.framePresetId`), captureRevision: hash(source.captureRevision, `${path}.captureRevision`), captureSpecHash: hash(source.captureSpecHash, `${path}.captureSpecHash`), algorithmVersion: enumeration(source.algorithmVersion, [VISIBILITY_CONTRIBUTION_ALGORITHM] as const, `${path}.algorithmVersion`), layers, requestedComponentIds: sortedStrings(source.requestedComponentIds, `${path}.requestedComponentIds`), coveredComponentIds: sortedStrings(source.coveredComponentIds, `${path}.coveredComponentIds`), createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (parsed.evidenceId !== frameVisibilityEvidenceId(parsed.projectId, parsed.captureRevision) || parsed.coveredComponentIds.some((id) => !parsed.requestedComponentIds.includes(id))) throw evidenceError('FRAME_VISIBILITY_IDENTITY_INVALID');
  const { revision, ...core } = parsed; if (revision !== workspaceHash(core)) throw evidenceError('FRAME_VISIBILITY_REVISION_INVALID');
  return parsed;
}

function parseLayer(value: unknown, path: string): FrameVisibilityLayerEvidence {
  const source = record(value, path); exactKeys(source, ['slotIndex','drawIndex','activeAttachmentRef','blendMode','status','visibleRatio','sourceAlphaSum','contributionAlphaSum','alphaPixels','edgePixels','reasonCode'], path);
  const status = enumeration(source.status, ['measured','unknown','invalid'] as const, `${path}.status`);
  const visibleRatio = nullableFinite(source.visibleRatio, `${path}.visibleRatio`); const contributionAlphaSum = nullableFinite(source.contributionAlphaSum, `${path}.contributionAlphaSum`);
  if (visibleRatio !== null && (visibleRatio < 0 || visibleRatio > 1)) throw evidenceError('FRAME_VISIBILITY_RATIO_INVALID');
  if (status === 'measured' ? visibleRatio === null || contributionAlphaSum === null || source.reasonCode !== null : visibleRatio !== null) throw evidenceError('FRAME_VISIBILITY_STATUS_INVALID');
  return { slotIndex: integer(source.slotIndex, `${path}.slotIndex`, 0), drawIndex: integer(source.drawIndex, `${path}.drawIndex`, 0), activeAttachmentRef: nullableText(source.activeAttachmentRef, `${path}.activeAttachmentRef`), blendMode: enumeration(source.blendMode, ['normal','add','multiply','screen','unsupported'] as const, `${path}.blendMode`), status, visibleRatio, sourceAlphaSum: finite(source.sourceAlphaSum, `${path}.sourceAlphaSum`, 0), contributionAlphaSum, alphaPixels: integer(source.alphaPixels, `${path}.alphaPixels`, 0), edgePixels: integer(source.edgePixels, `${path}.edgePixels`, 0), reasonCode: nullableText(source.reasonCode, `${path}.reasonCode`) };
}

function sortedStrings(value: unknown, path: string): string[] { const items = arrayOf(value, path, text); const sorted = [...new Set(items)].sort(compareUnicodeCodePoints); if (items.join('\0') !== sorted.join('\0')) throw evidenceError('FRAME_VISIBILITY_COMPONENT_ORDER_INVALID'); return items; }
function nullableFinite(value: unknown, path: string): number | null { return value === null ? null : finite(value, path); }
function finite(value: unknown, path: string, minimum = Number.NEGATIVE_INFINITY): number { if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) throw evidenceError(`FRAME_VISIBILITY_NUMBER_INVALID:${path}`); return value; }
function evidenceError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
