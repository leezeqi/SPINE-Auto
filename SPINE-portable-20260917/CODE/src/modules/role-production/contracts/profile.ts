import { arrayOf, bool, enumeration, fail, nullableText, record, text } from '../../contracts/validation.ts';
import { parseStyleBaseline, type StyleBaseline } from '../../style-lock/contracts.ts';
import {
  DELIVERY_LANES,
  PROFILE_STATES,
  REQUIREMENTS,
  finiteNumber,
  hashValue,
  nested,
  numberInteger,
  parseStrategyChain,
  sortedObjects,
  sortedStrings,
  versioned,
  type Requirement,
  type StrategyStep,
} from './base.ts';

export type DeliveryComponent = {
  schemaVersion: 'delivery-component-1';
  componentId: string;
  name: string;
  lane: typeof DELIVERY_LANES[number];
  semanticTags: string[];
  pixelOwnerId: string;
  useIds: string[];
  requirement: Requirement;
  condition: { kind: 'always' | 'overlay-enabled' | 'profile-expression'; expressionId: string | null };
  evidenceRefs: string[];
  strategyChain: StrategyStep[];
  geometryPolicy: { canvasWidth: number; canvasHeight: number; padding: number; allowTouchingEdge: boolean; transparent: boolean; coordinateSpace: string };
  occlusionPolicy: { fillRegionIds: string[]; seamRegionIds: string[]; visibility: 'full' | 'partial' | 'pose-specific' };
  resultPolicyRef: string;
};

export type FramePreset = {
  schemaVersion: 'frame-preset-2';
  framePresetId: string;
  animation: string;
  timeMicros: number;
  displayTimeMs: number;
  purpose: string;
  targetComponentIds: string[];
  visibility: 'visible' | 'isolated' | 'source-fallback';
  renderHash: string;
  scoreEvidence: { coverageCount: number; alphaPixelCount: number; occlusionScore: number; tieBreak: string };
  strategy: string;
  fallback: string | null;
  algorithmVersion: string;
};

type AssetEntry = {
  relativePath: string;
  kind: 'skel' | 'atlas' | 'atlas-png' | 'source' | 'psd' | 'spine-project';
  status: 'present' | 'absent' | 'proxy';
  sha256: string | null;
};

type EvidenceRecord = {
  schemaVersion: 'template-evidence-record-1';
  evidenceId: string;
  kind: 'runtime' | 'attachment' | 'region' | 'slot' | 'source' | 'psd' | 'historical';
  sourceRef: string;
  sha256: string | null;
  status: 'present' | 'absent' | 'proxy' | 'excluded-invalid';
};

type SpecialRule = {
  ruleId: string;
  componentId: string;
  triggerId: string;
  framePresetIds: string[];
  strategyChain: StrategyStep[];
  maskPolicy: 'none' | 'profile-static' | 'registration-required' | 'manual';
  userActions: string[];
};

type WeaponProfile = {
  weaponId: string;
  kind: 'complete' | 'shared-complete' | 'paired' | 'split-composite' | 'projectile' | 'mesh-deformed';
  componentIds: string[];
  pixelOwnerId: string;
  relationIds: string[];
  requirement: Requirement;
  strategyChain: StrategyStep[];
};

type EffectRule = {
  effectId: string;
  outputKind: 'none' | 'static' | 'sequence';
  componentIds: string[];
  framePresetIds: string[];
  runtimeFamilyRef: string | null;
  orderedSourceRefs: string[];
  sequenceExclusions: Array<{ sourceRef: string; ordinal: number; reasonCode: string }>;
  requirement: Requirement;
  strategyChain: StrategyStep[];
};

export type TemplateProductionProfile = {
  schemaVersion: 'template-production-profile-2';
  templateId: string;
  displayName: string;
  profileRevision: string;
  status: typeof PROFILE_STATES[number];
  assetFingerprint: { schemaVersion: 'asset-fingerprint-1'; fingerprint: string; psdStatus: 'present' | 'absent'; entries: AssetEntry[] };
  runtimeBinding: { schemaVersion: 'runtime-binding-1'; status: 'candidate' | 'validated' | 'blocked'; runtimeVersion: '3.8'; sourceCommit: string; adapterVersion: string; evidenceRefs: string[] };
  evidenceCatalog: EvidenceRecord[];
  deliveryComponents: DeliveryComponent[];
  framePresets: FramePreset[];
  specialPartRules: { mode: 'none' | 'rules'; rules: SpecialRule[] };
  weaponProfiles: WeaponProfile[];
  effectRules: EffectRule[];
  promptPolicy: { poseConstraints: string[]; compositionConstraints: string[]; canvasWidth: number; canvasHeight: number };
  styleBaseline?: StyleBaseline;
  resultPolicy: { resultPolicyId: string; technicalCheckIds: string[]; advisoryMetricIds: string[]; defaultAction: 'continue' | 'use-original' | 'skip-item'; userActions: string[] };
  acceptanceEvidence: Array<{ caseId: string; command: string; passedVersion: string; evidenceHash: string; fixtureRefs: string[] }>;
};

export function parseDeliveryComponent(value: unknown, path = '$'): DeliveryComponent {
  const source = versioned(value, path, 'delivery-component-1', ['componentId', 'name', 'lane', 'semanticTags', 'pixelOwnerId', 'useIds', 'requirement', 'condition', 'evidenceRefs', 'strategyChain', 'geometryPolicy', 'occlusionPolicy', 'resultPolicyRef']);
  const condition = nested(source.condition, path + '.condition', ['kind', 'expressionId']);
  const geometry = nested(source.geometryPolicy, path + '.geometryPolicy', ['canvasWidth', 'canvasHeight', 'padding', 'allowTouchingEdge', 'transparent', 'coordinateSpace']);
  const occlusion = nested(source.occlusionPolicy, path + '.occlusionPolicy', ['fillRegionIds', 'seamRegionIds', 'visibility']);
  const requirement = enumeration(source.requirement, REQUIREMENTS, path + '.requirement');
  const conditionKind = enumeration(condition.kind, ['always', 'overlay-enabled', 'profile-expression'] as const, path + '.condition.kind');
  if ((requirement === 'conditional') === (conditionKind === 'always')) fail('contract-condition-invalid', path + '.condition', 'condition does not match requirement');
  return {
    schemaVersion: 'delivery-component-1',
    componentId: text(source.componentId, path + '.componentId'),
    name: text(source.name, path + '.name'),
    lane: enumeration(source.lane, DELIVERY_LANES, path + '.lane'),
    semanticTags: sortedStrings(source.semanticTags, path + '.semanticTags'),
    pixelOwnerId: text(source.pixelOwnerId, path + '.pixelOwnerId'),
    useIds: sortedStrings(source.useIds, path + '.useIds'),
    requirement,
    condition: { kind: conditionKind, expressionId: nullableText(condition.expressionId, path + '.condition.expressionId') },
    evidenceRefs: sortedStrings(source.evidenceRefs, path + '.evidenceRefs'),
    strategyChain: parseStrategyChain(source.strategyChain, path + '.strategyChain'),
    geometryPolicy: {
      canvasWidth: numberInteger(geometry.canvasWidth, path + '.geometryPolicy.canvasWidth', 1),
      canvasHeight: numberInteger(geometry.canvasHeight, path + '.geometryPolicy.canvasHeight', 1),
      padding: numberInteger(geometry.padding, path + '.geometryPolicy.padding', 0),
      allowTouchingEdge: bool(geometry.allowTouchingEdge, path + '.geometryPolicy.allowTouchingEdge'),
      transparent: bool(geometry.transparent, path + '.geometryPolicy.transparent'),
      coordinateSpace: text(geometry.coordinateSpace, path + '.geometryPolicy.coordinateSpace'),
    },
    occlusionPolicy: {
      fillRegionIds: sortedStrings(occlusion.fillRegionIds, path + '.occlusionPolicy.fillRegionIds'),
      seamRegionIds: sortedStrings(occlusion.seamRegionIds, path + '.occlusionPolicy.seamRegionIds'),
      visibility: enumeration(occlusion.visibility, ['full', 'partial', 'pose-specific'] as const, path + '.occlusionPolicy.visibility'),
    },
    resultPolicyRef: text(source.resultPolicyRef, path + '.resultPolicyRef'),
  };
}

export function parseFramePreset(value: unknown, path = '$'): FramePreset {
  const source = versioned(value, path, 'frame-preset-2', ['framePresetId', 'animation', 'timeMicros', 'displayTimeMs', 'purpose', 'targetComponentIds', 'visibility', 'renderHash', 'scoreEvidence', 'strategy', 'fallback', 'algorithmVersion']);
  const score = nested(source.scoreEvidence, path + '.scoreEvidence', ['coverageCount', 'alphaPixelCount', 'occlusionScore', 'tieBreak']);
  const timeMicros = numberInteger(source.timeMicros, path + '.timeMicros', 0);
  const displayTimeMs = numberInteger(source.displayTimeMs, path + '.displayTimeMs', 0);
  if (displayTimeMs !== Math.round(timeMicros / 1000)) fail('frame-preset-display-time-invalid', path + '.displayTimeMs', String(displayTimeMs));
  return {
    schemaVersion: 'frame-preset-2',
    framePresetId: text(source.framePresetId, path + '.framePresetId'),
    animation: text(source.animation, path + '.animation'),
    timeMicros,
    displayTimeMs,
    purpose: text(source.purpose, path + '.purpose'),
    targetComponentIds: sortedStrings(source.targetComponentIds, path + '.targetComponentIds'),
    visibility: enumeration(source.visibility, ['visible', 'isolated', 'source-fallback'] as const, path + '.visibility'),
    renderHash: hashValue(source.renderHash, path + '.renderHash'),
    scoreEvidence: {
      coverageCount: numberInteger(score.coverageCount, path + '.scoreEvidence.coverageCount', 0),
      alphaPixelCount: numberInteger(score.alphaPixelCount, path + '.scoreEvidence.alphaPixelCount', 0),
      occlusionScore: finiteNumber(score.occlusionScore, path + '.scoreEvidence.occlusionScore'),
      tieBreak: text(score.tieBreak, path + '.scoreEvidence.tieBreak'),
    },
    strategy: text(source.strategy, path + '.strategy'),
    fallback: nullableText(source.fallback, path + '.fallback'),
    algorithmVersion: text(source.algorithmVersion, path + '.algorithmVersion'),
  };
}

export function parseTemplateProductionProfile(value: unknown, path = '$'): TemplateProductionProfile {
  const source = versioned(value, path, 'template-production-profile-2', ['templateId', 'displayName', 'profileRevision', 'status', 'assetFingerprint', 'runtimeBinding', 'evidenceCatalog', 'deliveryComponents', 'framePresets', 'specialPartRules', 'weaponProfiles', 'effectRules', 'promptPolicy', 'resultPolicy', 'acceptanceEvidence', ...(Object.hasOwn(record(value, path), 'styleBaseline') ? ['styleBaseline'] : [])]);
  const profile: TemplateProductionProfile = {
    schemaVersion: 'template-production-profile-2',
    templateId: text(source.templateId, path + '.templateId'),
    displayName: text(source.displayName, path + '.displayName'),
    profileRevision: hashValue(source.profileRevision, path + '.profileRevision'),
    status: enumeration(source.status, PROFILE_STATES, path + '.status'),
    assetFingerprint: parseAssetFingerprint(source.assetFingerprint, path + '.assetFingerprint'),
    runtimeBinding: parseRuntimeBinding(source.runtimeBinding, path + '.runtimeBinding'),
    evidenceCatalog: sortedObjects(arrayOf(source.evidenceCatalog, path + '.evidenceCatalog', parseEvidence), (entry) => entry.evidenceId, path + '.evidenceCatalog'),
    deliveryComponents: sortedObjects(arrayOf(source.deliveryComponents, path + '.deliveryComponents', parseDeliveryComponent), (entry) => entry.componentId, path + '.deliveryComponents'),
    framePresets: sortedObjects(arrayOf(source.framePresets, path + '.framePresets', parseFramePreset), (entry) => entry.framePresetId, path + '.framePresets'),
    specialPartRules: parseSpecialRules(source.specialPartRules, path + '.specialPartRules'),
    weaponProfiles: sortedObjects(arrayOf(source.weaponProfiles, path + '.weaponProfiles', parseWeaponProfile), (entry) => entry.weaponId, path + '.weaponProfiles'),
    effectRules: sortedObjects(arrayOf(source.effectRules, path + '.effectRules', parseEffectRule), (entry) => entry.effectId, path + '.effectRules'),
    promptPolicy: parsePromptPolicy(source.promptPolicy, path + '.promptPolicy'),
    ...(Object.hasOwn(source, 'styleBaseline') ? { styleBaseline: parseStyleBaseline(source.styleBaseline, path + '.styleBaseline') } : {}),
    resultPolicy: parseResultPolicy(source.resultPolicy, path + '.resultPolicy'),
    acceptanceEvidence: sortedObjects(arrayOf(source.acceptanceEvidence, path + '.acceptanceEvidence', parseAcceptanceEvidence), (entry) => entry.caseId, path + '.acceptanceEvidence'),
  };
  validateReferences(profile, path);
  if (profile.status === 'ready' && (profile.runtimeBinding.status !== 'validated' || profile.acceptanceEvidence.length === 0)) {
    fail('profile-ready-evidence-invalid', path, 'ready requires validated runtime and acceptance evidence');
  }
  return profile;
}

function parseAssetFingerprint(value: unknown, path: string): TemplateProductionProfile['assetFingerprint'] {
  const source = versioned(value, path, 'asset-fingerprint-1', ['fingerprint', 'psdStatus', 'entries']);
  const entries = sortedObjects(arrayOf(source.entries, path + '.entries', (entry, entryPath) => {
    const item = nested(entry, entryPath, ['relativePath', 'kind', 'status', 'sha256']);
    const status = enumeration(item.status, ['present', 'absent', 'proxy'] as const, entryPath + '.status');
    const sha256 = item.sha256 === null ? null : hashValue(item.sha256, entryPath + '.sha256');
    if ((status === 'absent') !== (sha256 === null)) fail('asset-fingerprint-sha-invalid', entryPath + '.sha256', status);
    return {
      relativePath: text(item.relativePath, entryPath + '.relativePath'),
      kind: enumeration(item.kind, ['skel', 'atlas', 'atlas-png', 'source', 'psd', 'spine-project'] as const, entryPath + '.kind'),
      status,
      sha256,
    };
  }), (entry) => entry.relativePath, path + '.entries');
  return {
    schemaVersion: 'asset-fingerprint-1',
    fingerprint: hashValue(source.fingerprint, path + '.fingerprint'),
    psdStatus: enumeration(source.psdStatus, ['present', 'absent'] as const, path + '.psdStatus'),
    entries,
  };
}

function parseRuntimeBinding(value: unknown, path: string): TemplateProductionProfile['runtimeBinding'] {
  const source = versioned(value, path, 'runtime-binding-1', ['status', 'runtimeVersion', 'sourceCommit', 'adapterVersion', 'evidenceRefs']);
  if (source.runtimeVersion !== '3.8') fail('runtime-binding-version-invalid', path + '.runtimeVersion', 'only Spine 3.8 is valid');
  return {
    schemaVersion: 'runtime-binding-1',
    status: enumeration(source.status, ['candidate', 'validated', 'blocked'] as const, path + '.status'),
    runtimeVersion: '3.8',
    sourceCommit: text(source.sourceCommit, path + '.sourceCommit'),
    adapterVersion: text(source.adapterVersion, path + '.adapterVersion'),
    evidenceRefs: sortedStrings(source.evidenceRefs, path + '.evidenceRefs'),
  };
}

function parseEvidence(value: unknown, path: string): EvidenceRecord {
  const source = versioned(value, path, 'template-evidence-record-1', ['evidenceId', 'kind', 'sourceRef', 'sha256', 'status']);
  return {
    schemaVersion: 'template-evidence-record-1',
    evidenceId: text(source.evidenceId, path + '.evidenceId'),
    kind: enumeration(source.kind, ['runtime', 'attachment', 'region', 'slot', 'source', 'psd', 'historical'] as const, path + '.kind'),
    sourceRef: text(source.sourceRef, path + '.sourceRef'),
    sha256: source.sha256 === null ? null : hashValue(source.sha256, path + '.sha256'),
    status: enumeration(source.status, ['present', 'absent', 'proxy', 'excluded-invalid'] as const, path + '.status'),
  };
}

function parseSpecialRules(value: unknown, path: string): TemplateProductionProfile['specialPartRules'] {
  const source = nested(value, path, ['mode', 'rules']);
  const mode = enumeration(source.mode, ['none', 'rules'] as const, path + '.mode');
  const rules = sortedObjects(arrayOf(source.rules, path + '.rules', (entry, entryPath) => {
    const item = nested(entry, entryPath, ['ruleId', 'componentId', 'triggerId', 'framePresetIds', 'strategyChain', 'maskPolicy', 'userActions']);
    return {
      ruleId: text(item.ruleId, entryPath + '.ruleId'),
      componentId: text(item.componentId, entryPath + '.componentId'),
      triggerId: text(item.triggerId, entryPath + '.triggerId'),
      framePresetIds: sortedStrings(item.framePresetIds, entryPath + '.framePresetIds'),
      strategyChain: parseStrategyChain(item.strategyChain, entryPath + '.strategyChain'),
      maskPolicy: enumeration(item.maskPolicy, ['none', 'profile-static', 'registration-required', 'manual'] as const, entryPath + '.maskPolicy'),
      userActions: sortedStrings(item.userActions, entryPath + '.userActions'),
    };
  }), (entry) => entry.ruleId, path + '.rules');
  if ((mode === 'none') !== (rules.length === 0)) fail('special-part-mode-invalid', path, 'none requires empty rules and rules requires entries');
  return { mode, rules };
}

function parseWeaponProfile(value: unknown, path: string): WeaponProfile {
  const source = nested(value, path, ['weaponId', 'kind', 'componentIds', 'pixelOwnerId', 'relationIds', 'requirement', 'strategyChain']);
  return {
    weaponId: text(source.weaponId, path + '.weaponId'),
    kind: enumeration(source.kind, ['complete', 'shared-complete', 'paired', 'split-composite', 'projectile', 'mesh-deformed'] as const, path + '.kind'),
    componentIds: sortedStrings(source.componentIds, path + '.componentIds'),
    pixelOwnerId: text(source.pixelOwnerId, path + '.pixelOwnerId'),
    relationIds: sortedStrings(source.relationIds, path + '.relationIds'),
    requirement: enumeration(source.requirement, REQUIREMENTS, path + '.requirement'),
    strategyChain: parseStrategyChain(source.strategyChain, path + '.strategyChain'),
  };
}

function parseEffectRule(value: unknown, path: string): EffectRule {
  const source = nested(value, path, ['effectId', 'outputKind', 'componentIds', 'framePresetIds', 'runtimeFamilyRef', 'orderedSourceRefs', 'sequenceExclusions', 'requirement', 'strategyChain']);
  const outputKind = enumeration(source.outputKind, ['none', 'static', 'sequence'] as const, path + '.outputKind');
  const componentIds = sortedStrings(source.componentIds, path + '.componentIds');
  const framePresetIds = sortedStrings(source.framePresetIds, path + '.framePresetIds');
  const runtimeFamilyRef = nullableText(source.runtimeFamilyRef, path + '.runtimeFamilyRef');
  const orderedSourceRefs = arrayOf(source.orderedSourceRefs, path + '.orderedSourceRefs', (entry, entryPath) => text(entry, entryPath));
  if (new Set(orderedSourceRefs).size !== orderedSourceRefs.length) fail('effect-source-order-duplicate', path + '.orderedSourceRefs', 'duplicates are forbidden');
  const sequenceExclusions = arrayOf(source.sequenceExclusions, path + '.sequenceExclusions', (entry, entryPath) => {
    const item = nested(entry, entryPath, ['sourceRef', 'ordinal', 'reasonCode']);
    return { sourceRef: text(item.sourceRef, entryPath + '.sourceRef'), ordinal: numberInteger(item.ordinal, entryPath + '.ordinal', 0), reasonCode: text(item.reasonCode, entryPath + '.reasonCode') };
  });
  if (sequenceExclusions.some((entry, index) => index > 0 && entry.ordinal <= sequenceExclusions[index - 1].ordinal) || new Set(sequenceExclusions.map((entry) => entry.sourceRef)).size !== sequenceExclusions.length || sequenceExclusions.some((entry) => orderedSourceRefs.includes(entry.sourceRef))) fail('effect-sequence-exclusion-invalid', path + '.sequenceExclusions', 'exclusions must be ordered and disjoint');
  const strategyChain = parseStrategyChain(source.strategyChain, path + '.strategyChain');
  if (outputKind === 'none' && (componentIds.length || framePresetIds.length || runtimeFamilyRef !== null || orderedSourceRefs.length || sequenceExclusions.length || strategyChain.length)) fail('effect-none-payload-invalid', path, 'none effect cannot contain production references');
  if (outputKind === 'sequence' && (runtimeFamilyRef === null || orderedSourceRefs.length < 2)) fail('effect-sequence-order-invalid', path, 'sequence requires runtime family and at least two ordered sources');
  if (outputKind === 'static' && (orderedSourceRefs.length !== 1 || sequenceExclusions.length)) fail('effect-static-source-invalid', path, 'static requires one source and no sequence exclusions');
  const sequenceLength = orderedSourceRefs.length + sequenceExclusions.length;
  if (sequenceExclusions.some((entry) => entry.ordinal >= sequenceLength)) fail('effect-sequence-exclusion-invalid', path + '.sequenceExclusions', 'ordinal exceeds sequence length');
  return { effectId: text(source.effectId, path + '.effectId'), outputKind, componentIds, framePresetIds, runtimeFamilyRef, orderedSourceRefs, sequenceExclusions, requirement: enumeration(source.requirement, REQUIREMENTS, path + '.requirement'), strategyChain };
}

function parsePromptPolicy(value: unknown, path: string): TemplateProductionProfile['promptPolicy'] {
  const source = nested(value, path, ['poseConstraints', 'compositionConstraints', 'canvasWidth', 'canvasHeight']);
  return {
    poseConstraints: sortedStrings(source.poseConstraints, path + '.poseConstraints'),
    compositionConstraints: sortedStrings(source.compositionConstraints, path + '.compositionConstraints'),
    canvasWidth: numberInteger(source.canvasWidth, path + '.canvasWidth', 1),
    canvasHeight: numberInteger(source.canvasHeight, path + '.canvasHeight', 1),
  };
}

function parseResultPolicy(value: unknown, path: string): TemplateProductionProfile['resultPolicy'] {
  const source = nested(value, path, ['resultPolicyId', 'technicalCheckIds', 'advisoryMetricIds', 'defaultAction', 'userActions']);
  return {
    resultPolicyId: text(source.resultPolicyId, path + '.resultPolicyId'),
    technicalCheckIds: sortedStrings(source.technicalCheckIds, path + '.technicalCheckIds'),
    advisoryMetricIds: sortedStrings(source.advisoryMetricIds, path + '.advisoryMetricIds'),
    defaultAction: enumeration(source.defaultAction, ['continue', 'use-original', 'skip-item'] as const, path + '.defaultAction'),
    userActions: sortedStrings(source.userActions, path + '.userActions'),
  };
}

function parseAcceptanceEvidence(value: unknown, path: string): TemplateProductionProfile['acceptanceEvidence'][number] {
  const source = nested(value, path, ['caseId', 'command', 'passedVersion', 'evidenceHash', 'fixtureRefs']);
  return {
    caseId: text(source.caseId, path + '.caseId'),
    command: text(source.command, path + '.command'),
    passedVersion: text(source.passedVersion, path + '.passedVersion'),
    evidenceHash: hashValue(source.evidenceHash, path + '.evidenceHash'),
    fixtureRefs: sortedStrings(source.fixtureRefs, path + '.fixtureRefs'),
  };
}

function validateReferences(profile: TemplateProductionProfile, path: string): void {
  if (profile.styleBaseline) {
    const evidence = new Set(profile.evidenceCatalog.filter((entry) => entry.status === 'present' && entry.sha256 !== null).map((entry) => entry.evidenceId));
    if (profile.styleBaseline.templateId !== profile.templateId || profile.styleBaseline.rules.some((rule) => rule.evidenceRefs.some((ref) => !evidence.has(ref)))) fail('profile-style-baseline-source-invalid', path + '.styleBaseline', 'baseline requires this template and present field sources');
  }
  const componentIds = new Set(profile.deliveryComponents.map((entry) => entry.componentId));
  const frameIds = new Set(profile.framePresets.map((entry) => entry.framePresetId));
  const requireComponents = (ids: readonly string[], refPath: string) => ids.forEach((id) => {
    if (!componentIds.has(id)) fail('profile-component-ref-missing', refPath, id);
  });
  const requireFrames = (ids: readonly string[], refPath: string) => ids.forEach((id) => {
    if (!frameIds.has(id)) fail('profile-frame-ref-missing', refPath, id);
  });
  profile.framePresets.forEach((entry, index) => requireComponents(entry.targetComponentIds, path + '.framePresets[' + index + ']'));
  profile.specialPartRules.rules.forEach((entry, index) => {
    requireComponents([entry.componentId], path + '.specialPartRules.rules[' + index + ']');
    requireFrames(entry.framePresetIds, path + '.specialPartRules.rules[' + index + ']');
  });
  profile.weaponProfiles.forEach((entry, index) => requireComponents(entry.componentIds, path + '.weaponProfiles[' + index + ']'));
  profile.effectRules.forEach((entry, index) => {
    requireComponents(entry.componentIds, path + '.effectRules[' + index + ']');
    requireFrames(entry.framePresetIds, path + '.effectRules[' + index + ']');
    const componentEvidenceRefs = new Set(entry.componentIds.flatMap((componentId) => profile.deliveryComponents.find((component) => component.componentId === componentId)?.evidenceRefs ?? []));
    entry.orderedSourceRefs.forEach((sourceRef) => {
      if (!componentEvidenceRefs.has(sourceRef)) fail('profile-effect-source-ref-missing', path + '.effectRules[' + index + '].orderedSourceRefs', sourceRef);
    });
    const assetSourceRefs = new Set(profile.assetFingerprint.entries.filter((asset) => asset.sha256 !== null).map((asset) => `asset://${profile.templateId}/${asset.relativePath}#${asset.sha256}`));
    entry.sequenceExclusions.forEach((exclusion) => {
      if (!assetSourceRefs.has(exclusion.sourceRef)) fail('profile-effect-excluded-source-ref-missing', path + '.effectRules[' + index + '].sequenceExclusions', exclusion.sourceRef);
    });
  });
}
