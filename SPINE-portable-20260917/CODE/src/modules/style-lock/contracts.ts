import { canonicalJson } from '../contracts/canonical.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { arrayOf, assertUnique, enumeration, exactKeys, hash, record, schema, text } from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export const STYLE_FIELDS = ['brushwork', 'coloring', 'linework', 'material-rendering', 'shading'] as const;
export type StyleRule = { field: typeof STYLE_FIELDS[number]; value: string };
export type StyleBaseline = {
  schemaVersion: 'style-baseline-1'; templateId: string; revision: string; algorithmVersion: string;
  rules: Array<StyleRule & { evidenceRefs: string[] }>;
};
export type StyleLock = {
  schemaVersion: 'style-lock-1'; styleLockId: string; draftId: string; templateId: string; profileRevision: string;
  revision: string; parentRevision: string | null; baselineRef: StyleBaseline | null;
  referenceRefs: ArtifactPointer[]; rules: StyleRule[]; userOverrides: StyleRule[];
  scope: 'project'; algorithmVersion: 'style-lock-rules-1'; status: 'baseline-missing' | 'configured';
};

export function styleLockId(draftId: string): string { return `style-lock-${workspaceHash(draftId).slice(7, 47)}`; }

export function parseStyleRules(value: unknown, path = '$'): StyleRule[] {
  const parsed = arrayOf(value, path, (entry, entryPath) => {
    const source = record(entry, entryPath); exactKeys(source, ['field', 'value'], entryPath);
    return { field: enumeration(source.field, STYLE_FIELDS, `${entryPath}.field`), value: text(source.value, `${entryPath}.value`) };
  });
  assertUnique(parsed.map((entry) => entry.field), path);
  return parsed;
}

export function effectiveStyleRules(baseline: StyleBaseline | null, overrides: StyleRule[]): StyleRule[] {
  const rules = new Map<StyleRule['field'], string>((baseline?.rules ?? []).map((entry) => [entry.field, entry.value]));
  for (const rule of overrides) rules.set(rule.field, rule.value);
  return STYLE_FIELDS.filter((field) => rules.has(field)).map((field) => ({ field, value: rules.get(field)! }));
}

export function parseStyleBaseline(value: unknown, path = '$'): StyleBaseline {
  const source = record(value, path); schema(source, 'style-baseline-1', path);
  exactKeys(source, ['schemaVersion', 'templateId', 'revision', 'algorithmVersion', 'rules'], path);
  const parsed: StyleBaseline = {
    schemaVersion: 'style-baseline-1', templateId: text(source.templateId, `${path}.templateId`), revision: hash(source.revision, `${path}.revision`), algorithmVersion: text(source.algorithmVersion, `${path}.algorithmVersion`),
    rules: arrayOf(source.rules, `${path}.rules`, (entry, entryPath) => {
      const rule = record(entry, entryPath); exactKeys(rule, ['field', 'value', 'evidenceRefs'], entryPath);
      const evidenceRefs = arrayOf(rule.evidenceRefs, `${entryPath}.evidenceRefs`, text);
      assertUnique(evidenceRefs, entryPath);
      if (!evidenceRefs.length) throw new Error('STYLE_BASELINE_EVIDENCE_REQUIRED');
      return { field: enumeration(rule.field, STYLE_FIELDS, `${entryPath}.field`), value: text(rule.value, `${entryPath}.value`), evidenceRefs };
    }),
  };
  assertUnique(parsed.rules.map((entry) => entry.field), `${path}.rules`);
  if (!parsed.rules.length) throw new Error('STYLE_BASELINE_RULES_REQUIRED');
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw new Error('STYLE_BASELINE_REVISION_INVALID');
  return parsed;
}

export function parseStyleLock(value: unknown, path = '$'): StyleLock {
  const source = record(value, path); schema(source, 'style-lock-1', path);
  exactKeys(source, ['schemaVersion', 'styleLockId', 'draftId', 'templateId', 'profileRevision', 'revision', 'parentRevision', 'baselineRef', 'referenceRefs', 'rules', 'userOverrides', 'scope', 'algorithmVersion', 'status'], path);
  const parsed: StyleLock = {
    schemaVersion: 'style-lock-1', styleLockId: text(source.styleLockId, `${path}.styleLockId`), draftId: text(source.draftId, `${path}.draftId`), templateId: text(source.templateId, `${path}.templateId`), profileRevision: hash(source.profileRevision, `${path}.profileRevision`), revision: hash(source.revision, `${path}.revision`), parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    baselineRef: source.baselineRef === null ? null : parseStyleBaseline(source.baselineRef, `${path}.baselineRef`), referenceRefs: arrayOf(source.referenceRefs, `${path}.referenceRefs`, parseArtifactPointer), rules: parseStyleRules(source.rules, `${path}.rules`), userOverrides: parseStyleRules(source.userOverrides, `${path}.userOverrides`), scope: enumeration(source.scope, ['project'] as const, `${path}.scope`), algorithmVersion: enumeration(source.algorithmVersion, ['style-lock-rules-1'] as const, `${path}.algorithmVersion`), status: enumeration(source.status, ['baseline-missing', 'configured'] as const, `${path}.status`),
  };
  assertUnique(parsed.referenceRefs.map((entry) => entry.sha256), `${path}.referenceRefs`);
  if (parsed.referenceRefs.some((entry) => !entry.mediaType.startsWith('image/') || entry.byteLength < 1)
    || parsed.styleLockId !== styleLockId(parsed.draftId) || (parsed.baselineRef && parsed.baselineRef.templateId !== parsed.templateId)
    || parsed.status !== (parsed.baselineRef ? 'configured' : 'baseline-missing')
    || canonicalJson(parsed.rules) !== canonicalJson(effectiveStyleRules(parsed.baselineRef, parsed.userOverrides))) throw new Error('STYLE_LOCK_BINDING_INVALID');
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw new Error('STYLE_LOCK_REVISION_INVALID');
  return parsed;
}
