import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type ResultSummaryRevision = {
  schemaVersion: 'result-summary-revision-1';
  summaryId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  inputHeads: { profileRevision: string; planRevision: string; coverageRevision: string | null };
  entries: Array<{
    componentId: string;
    requirement: 'expected' | 'optional' | 'conditional' | 'diagnostic-only';
    status: 'available' | 'failed' | 'skipped' | 'missing' | 'stale' | 'unknown';
    profileSource: { templateId: string; profileRevision: string };
    current: { entityType: string | null; entityId: string | null; revisionId: string | null; inputHeadRevisions: string[] };
    strategyTrace: string[];
    issueCodes: string[];
    actions: Array<{ actionId: string; targetStage: 'processing-components' | 'processing-special' | 'result-summarizing'; targetRef: string }>;
    blocking: false;
  }>;
  groups: Array<{ requirement: 'expected' | 'optional' | 'conditional' | 'diagnostic-only'; counts: { available: number; failed: number; skipped: number; missing: number; stale: number; unknown: number; total: number } }>;
  totals: { available: number; failed: number; skipped: number; missing: number; stale: number; unknown: number; total: number };
  advisories: Array<{ advisoryId: string; objectRef: string; reasonCode: string; blocking: false; userOwnsDecision: true }>;
  technical: { consistencyChecksPassed: true; contentGateApplied: false; blocksContinue: false; blocksExport: false };
  nextAction: 'continue-to-export';
  createdAt: string;
};

const REQUIREMENTS = ['expected', 'optional', 'conditional', 'diagnostic-only'] as const;
const STATUSES = ['available', 'failed', 'skipped', 'missing', 'stale', 'unknown'] as const;
export function parseResultSummaryRevision(value: unknown, path = '$'): ResultSummaryRevision {
  const source = record(value, path); schema(source, 'result-summary-revision-1', path);
  exactKeys(source, ['schemaVersion', 'summaryId', 'revision', 'parentRevision', 'draftId', 'inputHeads', 'entries', 'groups', 'totals', 'advisories', 'technical', 'nextAction', 'createdAt'], path);
  const heads = record(source.inputHeads, `${path}.inputHeads`); exactKeys(heads, ['profileRevision', 'planRevision', 'coverageRevision'], `${path}.inputHeads`);
  const entries = arrayOf(source.entries, `${path}.entries`, (entry, entryPath) => {
    const item = record(entry, entryPath); exactKeys(item, ['componentId', 'requirement', 'status', 'profileSource', 'current', 'strategyTrace', 'issueCodes', 'actions', 'blocking'], entryPath);
    const profileSource = record(item.profileSource, `${entryPath}.profileSource`); exactKeys(profileSource, ['templateId', 'profileRevision'], `${entryPath}.profileSource`);
    const current = record(item.current, `${entryPath}.current`); exactKeys(current, ['entityType', 'entityId', 'revisionId', 'inputHeadRevisions'], `${entryPath}.current`);
    const actions = arrayOf(item.actions, `${entryPath}.actions`, (action, actionPath) => { const value = record(action, actionPath); exactKeys(value, ['actionId', 'targetStage', 'targetRef'], actionPath); return { actionId: text(value.actionId, `${actionPath}.actionId`), targetStage: enumeration(value.targetStage, ['processing-components', 'processing-special', 'result-summarizing'] as const, `${actionPath}.targetStage`), targetRef: text(value.targetRef, `${actionPath}.targetRef`) }; });
    if (item.blocking !== false || actions.length < 1) throw resultSummaryError('RESULT_SUMMARY_ENTRY_POLICY_INVALID');
    return { componentId: text(item.componentId, `${entryPath}.componentId`), requirement: enumeration(item.requirement, REQUIREMENTS, `${entryPath}.requirement`), status: enumeration(item.status, STATUSES, `${entryPath}.status`), profileSource: { templateId: text(profileSource.templateId, `${entryPath}.profileSource.templateId`), profileRevision: hash(profileSource.profileRevision, `${entryPath}.profileSource.profileRevision`) }, current: { entityType: nullableText(current.entityType, `${entryPath}.current.entityType`), entityId: nullableText(current.entityId, `${entryPath}.current.entityId`), revisionId: nullableHash(current.revisionId, `${entryPath}.current.revisionId`), inputHeadRevisions: sortedHashes(current.inputHeadRevisions, `${entryPath}.current.inputHeadRevisions`) }, strategyTrace: sortedStrings(item.strategyTrace, `${entryPath}.strategyTrace`), issueCodes: sortedStrings(item.issueCodes, `${entryPath}.issueCodes`), actions, blocking: false as const };
  });
  assertOrdered(entries.map((entry) => entry.componentId), 'RESULT_SUMMARY_ENTRY_ORDER_INVALID');
  const groups = arrayOf(source.groups, `${path}.groups`, (group, groupPath) => { const value = record(group, groupPath); exactKeys(value, ['requirement', 'counts'], groupPath); return { requirement: enumeration(value.requirement, REQUIREMENTS, `${groupPath}.requirement`), counts: parseCounts(value.counts, `${groupPath}.counts`) }; });
  if (groups.map((entry) => entry.requirement).join('\0') !== REQUIREMENTS.join('\0')) throw resultSummaryError('RESULT_SUMMARY_GROUP_ORDER_INVALID');
  const advisories = arrayOf(source.advisories, `${path}.advisories`, (advisory, advisoryPath) => { const value = record(advisory, advisoryPath); exactKeys(value, ['advisoryId', 'objectRef', 'reasonCode', 'blocking', 'userOwnsDecision'], advisoryPath); if (value.blocking !== false || value.userOwnsDecision !== true) throw resultSummaryError('RESULT_SUMMARY_ADVISORY_BLOCKING_FORBIDDEN'); return { advisoryId: text(value.advisoryId, `${advisoryPath}.advisoryId`), objectRef: text(value.objectRef, `${advisoryPath}.objectRef`), reasonCode: text(value.reasonCode, `${advisoryPath}.reasonCode`), blocking: false as const, userOwnsDecision: true as const }; });
  assertOrdered(advisories.map((entry) => entry.advisoryId), 'RESULT_SUMMARY_ADVISORY_ORDER_INVALID');
  const technical = record(source.technical, `${path}.technical`); exactKeys(technical, ['consistencyChecksPassed', 'contentGateApplied', 'blocksContinue', 'blocksExport'], `${path}.technical`);
  if (technical.consistencyChecksPassed !== true || technical.contentGateApplied !== false || technical.blocksContinue !== false || technical.blocksExport !== false) throw resultSummaryError('RESULT_SUMMARY_TECHNICAL_POLICY_INVALID');
  const parsed: ResultSummaryRevision = { schemaVersion: 'result-summary-revision-1', summaryId: text(source.summaryId, `${path}.summaryId`), revision: hash(source.revision, `${path}.revision`), parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`), draftId: text(source.draftId, `${path}.draftId`), inputHeads: { profileRevision: hash(heads.profileRevision, `${path}.inputHeads.profileRevision`), planRevision: hash(heads.planRevision, `${path}.inputHeads.planRevision`), coverageRevision: heads.coverageRevision === null ? null : hash(heads.coverageRevision, `${path}.inputHeads.coverageRevision`) }, entries, groups, totals: parseCounts(source.totals, `${path}.totals`), advisories, technical: { consistencyChecksPassed: true, contentGateApplied: false, blocksContinue: false, blocksExport: false }, nextAction: enumeration(source.nextAction, ['continue-to-export'] as const, `${path}.nextAction`), createdAt: isoUtc(source.createdAt, `${path}.createdAt`) };
  const expectedTotals = count(entries); if (JSON.stringify(expectedTotals) !== JSON.stringify(parsed.totals)) throw resultSummaryError('RESULT_SUMMARY_TOTALS_INVALID');
  for (const group of parsed.groups) if (JSON.stringify(count(entries.filter((entry) => entry.requirement === group.requirement))) !== JSON.stringify(group.counts)) throw resultSummaryError('RESULT_SUMMARY_GROUP_COUNTS_INVALID');
  const { revision, ...core } = parsed; if (revision !== workspaceHash(core)) throw resultSummaryError('RESULT_SUMMARY_REVISION_INVALID'); return parsed;
}
function parseCounts(value: unknown, path: string) { const source = record(value, path); exactKeys(source, [...STATUSES, 'total'], path); return { available: integer(source.available, `${path}.available`, 0), failed: integer(source.failed, `${path}.failed`, 0), skipped: integer(source.skipped, `${path}.skipped`, 0), missing: integer(source.missing, `${path}.missing`, 0), stale: integer(source.stale, `${path}.stale`, 0), unknown: integer(source.unknown, `${path}.unknown`, 0), total: integer(source.total, `${path}.total`, 0) }; }
function count(entries: ResultSummaryRevision['entries']) { return { available: entries.filter((e) => e.status === 'available').length, failed: entries.filter((e) => e.status === 'failed').length, skipped: entries.filter((e) => e.status === 'skipped').length, missing: entries.filter((e) => e.status === 'missing').length, stale: entries.filter((e) => e.status === 'stale').length, unknown: entries.filter((e) => e.status === 'unknown').length, total: entries.length }; }
function sortedStrings(value: unknown, path: string) { const parsed = arrayOf(value, path, (entry, entryPath) => text(entry, entryPath)); assertOrdered(parsed, `RESULT_SUMMARY_STRING_ORDER_INVALID:${path}`); return parsed; }
function sortedHashes(value: unknown, path: string) { const parsed = arrayOf(value, path, (entry, entryPath) => hash(entry, entryPath)); assertOrdered(parsed, `RESULT_SUMMARY_HASH_ORDER_INVALID:${path}`); return parsed; }
function assertOrdered(values: string[], code: string) { if (new Set(values).size !== values.length || values.some((entry, index) => index > 0 && values[index - 1] >= entry)) throw resultSummaryError(code); }
function nullableText(value: unknown, path: string) { return value === null ? null : text(value, path); } function nullableHash(value: unknown, path: string) { return value === null ? null : hash(value, path); }
export function resultSummaryError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
