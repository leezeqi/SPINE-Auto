import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORKFLOW_DRIFT_CASES, WORKFLOW_TRANSITIONS } from '../../src/modules/role-production/contracts/index.ts';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SOURCE_DOCUMENT = '2026-08-24-基于Spine模板的角色部件生产功能与开发方案.md';
export const SOURCE_SHA256 = 'ec7c085af98a37e1fc0d27fce912462fad5348f4fa567ed27dc959d972949023';
export const FEATURE_IDS = Object.freeze(['F01','F02','F03','F04','F05','F06','F07','F08','F09','SYS01','SYS02','SYS03','SYS04','SYS05','SYS06','SYS07','SYS08']);
export const EXPECTED_CASE_COUNTS = Object.freeze({ F01:7,F02:6,F03:7,F04:10,F05:8,F06:9,F07:6,F08:10,F09:7,SYS01:3,SYS02:3,SYS03:3,SYS04:3,SYS05:3,SYS06:4,SYS07:4,SYS08:4,WFD:13 });
export const RESKIN_CASE_IDS = Object.freeze([
  'CASE-F03-RESKIN-STYLE',
  'CASE-F04-RESKIN-AUTO-FRAMES',
  'CASE-F04-RESKIN-MANUAL',
  'CASE-F04-RESKIN-VIEWS',
  'CASE-F05-RESKIN-PROMPT',
  'CASE-F06-RESKIN-SPLIT',
  'CASE-F08-RESKIN-DIAGNOSTICS',
  'CASE-F08-RESKIN-REPAIR',
  'CASE-F08-RESKIN-SELECTION',
  'CASE-F09-RESKIN-EXPORT',
  'CASE-SYS07-RESKIN-WORKSPACE',
  'CASE-SYS08-RESKIN-EVIDENCE',
]);

const OWNER_PATHS = Object.freeze({
  F01: ['src/modules/spine-runtime', 'src/modules/template-evidence', 'src/modules/template-profiles'],
  F02: ['src/modules/role-production'],
  F03: ['src/modules/identity'],
  F04: ['src/modules/production-planner', 'src/modules/frame-capture'],
  F05: ['src/modules/generation-preflight', 'src/modules/image-generation', 'src/modules/provider'],
  F06: ['src/modules/image-processing', 'src/modules/component-revisions'],
  F07: ['src/modules/special-part-production', 'src/modules/weapon-production', 'src/modules/effect-production'],
  F08: ['src/modules/result-summary', 'src/modules/result-diagnostics', 'src/modules/repair-plan', 'src/modules/technical-checks'],
  F09: ['src/modules/role-production-export', 'src/modules/component-export'],
  SYS01: ['src/modules/workspace-kernel', 'src/modules/workspace-records', 'src/modules/workspace-recovery'],
  SYS02: ['src/modules/jobs'],
  SYS03: ['src/modules/dependency-graph'],
  SYS04: ['src/domain/api-settings', 'src/modules/provider', 'src/modules/generation-preflight'],
  SYS05: ['src/modules/technical-checks'],
  SYS06: ['src/modules/technical-checks', 'src/modules/role-production-export'],
  SYS07: ['src/modules/workflow-projection', 'src/modules/role-production-workbench'],
  SYS08: ['scripts/role-production-v3'],
});

export class V3ContractError extends Error {
  constructor(code, message) {
    super(code + ': ' + message);
    this.name = 'V3ContractError';
    this.code = code;
    this.recoveryAction = 'rebuild-role-production-contract-and-runtime-inputs';
  }
}

export function buildAcceptanceContract({ projectRoot = REPO_ROOT } = {}) {
  const sourcePath = path.resolve(projectRoot, '..', 'docs', SOURCE_DOCUMENT);
  const bytes = fs.readFileSync(sourcePath);
  const sourceSha256 = digest(bytes);
  if (sourceSha256 !== SOURCE_SHA256) fail('SOURCE_DOCUMENT_DRIFT', sourceSha256);
  const sourceText = bytes.toString('utf8');
  const caseIds = [...new Set([...sourceText.matchAll(/CASE-[A-Z0-9-]+/g)].map((match) => match[0]).filter((id) => !id.endsWith('-')))].sort();
  const cases = caseIds.map((caseId) => {
    const group = caseGroup(caseId);
    return {
      caseId,
      featureId: group === 'WFD' ? 'SYS08' : group,
      caseGroup: group,
      evidenceRefs: [SOURCE_DOCUMENT + '#' + caseId],
      required: true,
    };
  });
  return {
    schemaVersion: 'role-production-v3-contract-1',
    sourceDocument: SOURCE_DOCUMENT,
    sourceSha256,
    features: FEATURE_IDS.map((featureId) => ({ featureId, ownerAndPaths: OWNER_PATHS[featureId] })),
    cases,
    workflowTransitionIds: WORKFLOW_TRANSITIONS.map((entry) => entry.id),
    workflowDriftCaseIds: WORKFLOW_DRIFT_CASES.map((entry) => entry.id),
    realOrExternalProviderRequests: 0,
  };
}

export function validateAcceptanceContract(contract) {
  exactKeys(contract, ['schemaVersion','sourceDocument','sourceSha256','features','cases','workflowTransitionIds','workflowDriftCaseIds','realOrExternalProviderRequests'], 'contract');
  if (contract.schemaVersion !== 'role-production-v3-contract-1' || contract.sourceDocument !== SOURCE_DOCUMENT || contract.sourceSha256 !== SOURCE_SHA256) fail('CONTRACT_SOURCE_INVALID', contract.sourceSha256);
  if (contract.realOrExternalProviderRequests !== 0) fail('CONTRACT_LIVE_REQUEST_INVALID', String(contract.realOrExternalProviderRequests));
  exactSet(contract.features.map((entry) => entry.featureId), FEATURE_IDS, 'CONTRACT_FEATURE_SET_INVALID');
  for (const feature of contract.features) {
    exactKeys(feature, ['featureId','ownerAndPaths'], 'feature:' + feature.featureId);
    if (!Array.isArray(feature.ownerAndPaths) || feature.ownerAndPaths.length === 0) fail('CONTRACT_OWNER_PATH_MISSING', feature.featureId);
  }
  const expectedCaseCount = Object.values(EXPECTED_CASE_COUNTS).reduce((total, count) => total + count, 0);
  if (!Array.isArray(contract.cases) || contract.cases.length !== expectedCaseCount) fail('CONTRACT_CASE_COUNT_INVALID', String(contract.cases?.length));
  unique(contract.cases.map((entry) => entry.caseId), 'CONTRACT_CASE_DUPLICATE');
  const counts = {};
  for (const item of contract.cases) {
    exactKeys(item, ['caseId','featureId','caseGroup','evidenceRefs','required'], 'case:' + item.caseId);
    if (item.required !== true || !FEATURE_IDS.includes(item.featureId)) fail('CONTRACT_CASE_OWNER_INVALID', item.caseId);
    if (!Array.isArray(item.evidenceRefs) || item.evidenceRefs.length === 0 || item.evidenceRefs.some((ref) => typeof ref !== 'string' || !ref.length)) fail('CONTRACT_CASE_EVIDENCE_MISSING', item.caseId);
    counts[item.caseGroup] = (counts[item.caseGroup] ?? 0) + 1;
  }
  if (JSON.stringify(counts) !== JSON.stringify(EXPECTED_CASE_COUNTS)) fail('CONTRACT_CASE_DISTRIBUTION_INVALID', JSON.stringify(counts));
  exactSet(contract.cases.filter((entry) => entry.caseId.includes('-RESKIN-')).map((entry) => entry.caseId), RESKIN_CASE_IDS, 'CONTRACT_RESKIN_SET_INVALID');
  exactSet(contract.workflowTransitionIds, Array.from({ length: 12 }, (_, index) => 'WFT-' + String(index + 1).padStart(2, '0')), 'CONTRACT_WFT_SET_INVALID');
  exactSet(contract.workflowDriftCaseIds, WORKFLOW_DRIFT_CASES.map((entry) => entry.id), 'CONTRACT_WFD_SET_INVALID');
  return { featureCount: 17, caseCount: expectedCaseCount, workflowTransitionCount: 12, workflowDriftCaseCount: 13 };
}

export function runContractMutationTests(contract) {
  const mutations = [
    ['feature-missing', (copy) => copy.features.shift(), 'CONTRACT_FEATURE_SET_INVALID'],
    ['case-missing', (copy) => copy.cases.shift(), 'CONTRACT_CASE_COUNT_INVALID'],
    ['wft-missing', (copy) => copy.workflowTransitionIds.pop(), 'CONTRACT_WFT_SET_INVALID'],
    ['wfd-missing', (copy) => copy.workflowDriftCaseIds.pop(), 'CONTRACT_WFD_SET_INVALID'],
    ['evidence-missing', (copy) => { copy.cases[0].evidenceRefs = []; }, 'CONTRACT_CASE_EVIDENCE_MISSING'],
    ['owner-path-missing', (copy) => { copy.features[0].ownerAndPaths = []; }, 'CONTRACT_OWNER_PATH_MISSING'],
    ['reskin-case-replaced', (copy) => { copy.cases.find((entry) => entry.caseId === RESKIN_CASE_IDS[0]).caseId = 'CASE-F03-RESKIN-OLD'; }, 'CONTRACT_RESKIN_SET_INVALID'],
  ];
  for (const [name, mutate, code] of mutations) {
    const copy = structuredClone(contract);
    mutate(copy);
    try {
      validateAcceptanceContract(copy);
      fail('CONTRACT_MUTATION_NOT_REJECTED', name);
    } catch (error) {
      if (!(error instanceof V3ContractError) || error.code !== code) throw error;
    }
  }
  return mutations.map(([name]) => name);
}

export function aggregateFeatureStatus(caseResults, featureId) {
  const selected = caseResults.filter((entry) => entry.featureId === featureId);
  if (selected.length === 0 || selected.some((entry) => entry.status === 'failed')) return 'failed';
  if (selected.some((entry) => entry.status === 'missing')) return 'missing';
  return 'passed';
}

function caseGroup(caseId) {
  const match = caseId.match(/^CASE-(F0[1-9]|SYS0[1-8]|WFD)-/);
  if (!match) fail('SOURCE_CASE_ID_INVALID', caseId);
  return match[1];
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function exactSet(actual, expected, code) {
  unique(actual, code);
  if (actual.length !== expected.length || expected.some((value) => !actual.includes(value))) fail(code, actual.join(','));
}

function unique(values, code) {
  if (new Set(values).size !== values.length) fail(code, values.join(','));
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('CONTRACT_OBJECT_INVALID', label);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) fail('CONTRACT_FIELDS_INVALID', label + ':' + actual.join(','));
}

function fail(code, message) {
  throw new V3ContractError(code, message);
}
