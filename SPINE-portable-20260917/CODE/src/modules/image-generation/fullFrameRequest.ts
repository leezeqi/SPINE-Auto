import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { arrayOf, enumeration, exactKeys, hash, record, schema, text } from '../contracts/validation.ts';
import type { GenerationBackground } from '../background-removal/generationBackground.ts';
import { generationBackgroundPrompt } from '../background-removal/generationBackground.ts';
import type { StyleLock, StyleRule } from '../style-lock/contracts.ts';
import { STYLE_FIELDS } from '../style-lock/contracts.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export const FULL_FRAME_REFERENCE_ROLES = ['identity', 'pose-structure', 'style', 'pose-structure-style', 'weapon-structure', 'weapon-structure-style'] as const;
export type FullFrameReferenceRole = typeof FULL_FRAME_REFERENCE_ROLES[number];
export type FullFrameReferenceBinding = {
  artifactRef: string;
  sha256: string;
  role: FullFrameReferenceRole;
  sourceRevision: string;
  additionalSourceRevisions?: string[];
  responsibility: 'new-character-identity' | 'pose-perspective-boundary' | 'drawing-style-only' | 'pose-perspective-and-drawing-style' | 'whole-weapon-boundary' | 'whole-weapon-and-drawing-style';
};
export type FullFramePromptBlock = {
  kind: 'user-character' | 'task-supplement' | 'style-lock' | 'pose-composition' | 'output-contract' | 'background' | 'negative';
  text: string;
};
export type FullFramePromptSnapshot = {
  schemaVersion: 'full-frame-prompt-snapshot-1';
  revision: string;
  userPrompt: string;
  negativePrompt: string;
  taskSupplement: string;
  styleLockRevision: string | null;
  styleLockStatus: 'missing' | 'baseline-missing' | 'configured';
  styleRules: StyleRule[];
  blocks: FullFramePromptBlock[];
  negativePromptDelivery: 'separate' | 'merged';
  positivePrompt: string;
  sentPrompt: string;
  sentNegativePrompt: string | null;
  fieldMapping: {
    positive: 'prompt';
    negative: 'negativePrompt' | 'prompt:negative-block';
  };
};

export function buildFullFramePromptSnapshot(input: {
  outputKind?: 'full-character-frame' | 'full-weapon';
  userPrompt: string;
  negativePrompt: string;
  taskSupplement?: string;
  styleLock?: StyleLock | null;
  poseConstraints: string[];
  compositionConstraints: string[];
  targetResponsibilities: string[];
  background: GenerationBackground;
  negativePromptDelivery: 'separate' | 'merged';
}): FullFramePromptSnapshot {
  const userPrompt = requiredText(input.userPrompt, 'FULL_FRAME_USER_PROMPT_REQUIRED');
  const negativePrompt = optionalText(input.negativePrompt, 'FULL_FRAME_NEGATIVE_PROMPT_INVALID');
  const taskSupplement = optionalText(input.taskSupplement ?? '', 'FULL_FRAME_TASK_SUPPLEMENT_INVALID');
  const styleLock = input.styleLock ?? null;
  const styleRules = [...(styleLock?.rules ?? [])].sort((left, right) => compareUnicodeCodePoints(left.field, right.field));
  const pose = [...new Set([...input.poseConstraints, ...input.compositionConstraints].map((value) => value.trim()).filter(Boolean))];
  const responsibilities = [...new Set(input.targetResponsibilities.map((value) => value.trim()).filter(Boolean))];
  const blocks: FullFramePromptBlock[] = [{ kind: 'user-character', text: userPrompt }];
  if (taskSupplement) blocks.push({ kind: 'task-supplement', text: taskSupplement });
  if (styleRules.length) blocks.push({ kind: 'style-lock', text: `画法约束（只约束画法，不继承参考角色身份、服装或装备）：${styleRules.map((entry) => `${entry.field}=${entry.value}`).join('；')}` });
  if (pose.length) blocks.push({ kind: 'pose-composition', text: `动作、透视与构图边界：${pose.join('；')}` });
  blocks.push({ kind: 'output-contract', text: input.outputKind === 'full-weapon' ? '生成用户描述所需的完整新武器整图，独立展示整个装备对象，不生成人物、肢体、握持的手或分段组件；完整武器参考只提供形态与透视边界，人物描述用于装备身份与画法一致性，不继承参考的旧装备内容。' : `生成当前参考帧动作下的完整新角色整图，不携带独立武器或独立装备，空手保留动作；用户描述的独立武器另图生成。组件仅用于后续定位与拆分，不要只画局部${responsibilities.length ? `。待定位部位：${responsibilities.join('、')}` : ''}` });
  const backgroundText = generationBackgroundPrompt(input.background);
  if (backgroundText) blocks.push({ kind: 'background', text: backgroundText });
  const positivePrompt = blocks.map((entry) => entry.text).join('\n\n');
  const sentNegativePrompt = input.negativePromptDelivery === 'separate' ? negativePrompt || null : null;
  if (negativePrompt && input.negativePromptDelivery === 'merged') blocks.push({ kind: 'negative', text: `负向约束（用户原文）：${negativePrompt}` });
  const sentPrompt = blocks.filter((entry) => entry.kind !== 'negative').map((entry) => entry.text).join('\n\n')
    + (negativePrompt && input.negativePromptDelivery === 'merged' ? `\n\n负向约束（用户原文）：${negativePrompt}` : '');
  const core = {
    schemaVersion: 'full-frame-prompt-snapshot-1' as const,
    userPrompt,
    negativePrompt,
    taskSupplement,
    styleLockRevision: styleLock?.revision ?? null,
    styleLockStatus: styleLock?.status ?? 'missing' as const,
    styleRules,
    blocks,
    negativePromptDelivery: input.negativePromptDelivery,
    positivePrompt,
    sentPrompt,
    sentNegativePrompt,
    fieldMapping: { positive: 'prompt' as const, negative: input.negativePromptDelivery === 'separate' ? 'negativePrompt' as const : 'prompt:negative-block' as const },
  };
  return parseFullFramePromptSnapshot({ ...core, revision: workspaceHash(core) }, '$', input.outputKind);
}

export function parseFullFramePromptSnapshot(value: unknown, path = '$', outputKind: 'full-character-frame' | 'full-weapon' = 'full-character-frame'): FullFramePromptSnapshot {
  const source = record(value, path); schema(source, 'full-frame-prompt-snapshot-1', path);
  exactKeys(source, ['schemaVersion','revision','userPrompt','negativePrompt','taskSupplement','styleLockRevision','styleLockStatus','styleRules','blocks','negativePromptDelivery','positivePrompt','sentPrompt','sentNegativePrompt','fieldMapping'], path);
  const styleRules = arrayOf(source.styleRules, `${path}.styleRules`, (entry, entryPath) => {
    const rule = record(entry, entryPath); exactKeys(rule, ['field','value'], entryPath);
    return { field: enumeration(rule.field, STYLE_FIELDS, `${entryPath}.field`), value: text(rule.value, `${entryPath}.value`) };
  });
  if (new Set(styleRules.map((entry) => entry.field)).size !== styleRules.length || canonicalJson(styleRules) !== canonicalJson([...styleRules].sort((a, b) => compareUnicodeCodePoints(a.field, b.field)))) throw fullFrameError('FULL_FRAME_STYLE_RULES_INVALID');
  const blocks = arrayOf(source.blocks, `${path}.blocks`, (entry, entryPath) => {
    const block = record(entry, entryPath); exactKeys(block, ['kind','text'], entryPath);
    return { kind: enumeration(block.kind, ['user-character','task-supplement','style-lock','pose-composition','output-contract','background','negative'] as const, `${entryPath}.kind`), text: text(block.text, `${entryPath}.text`) };
  });
  const mapping = record(source.fieldMapping, `${path}.fieldMapping`); exactKeys(mapping, ['positive','negative'], `${path}.fieldMapping`);
  const delivery = enumeration(source.negativePromptDelivery, ['separate','merged'] as const, `${path}.negativePromptDelivery`);
  const negativePrompt = text(source.negativePrompt, `${path}.negativePrompt`, true);
  const sentNegativePrompt = source.sentNegativePrompt === null ? null : text(source.sentNegativePrompt, `${path}.sentNegativePrompt`);
  const parsed: FullFramePromptSnapshot = {
    schemaVersion: 'full-frame-prompt-snapshot-1', revision: hash(source.revision, `${path}.revision`),
    userPrompt: text(source.userPrompt, `${path}.userPrompt`), negativePrompt, taskSupplement: text(source.taskSupplement, `${path}.taskSupplement`, true),
    styleLockRevision: source.styleLockRevision === null ? null : hash(source.styleLockRevision, `${path}.styleLockRevision`),
    styleLockStatus: enumeration(source.styleLockStatus, ['missing','baseline-missing','configured'] as const, `${path}.styleLockStatus`), styleRules,
    blocks, negativePromptDelivery: delivery, positivePrompt: text(source.positivePrompt, `${path}.positivePrompt`), sentPrompt: text(source.sentPrompt, `${path}.sentPrompt`), sentNegativePrompt,
    fieldMapping: { positive: enumeration(mapping.positive, ['prompt'] as const, `${path}.fieldMapping.positive`), negative: enumeration(mapping.negative, ['negativePrompt','prompt:negative-block'] as const, `${path}.fieldMapping.negative`) },
  };
  const userBlocks = blocks.filter((entry) => entry.kind === 'user-character');
  const outputBlocks = blocks.filter((entry) => entry.kind === 'output-contract');
  const negativeBlocks = blocks.filter((entry) => entry.kind === 'negative');
  if (userBlocks.length !== 1 || userBlocks[0].text !== parsed.userPrompt || outputBlocks.length !== 1 || !outputBlocks[0].text.includes(outputKind === 'full-weapon' ? '完整新武器整图' : '完整新角色整图')) throw fullFrameError('FULL_FRAME_PROMPT_BLOCKS_INVALID');
  if (delivery === 'separate' ? (parsed.fieldMapping.negative !== 'negativePrompt' || sentNegativePrompt !== (negativePrompt || null) || negativeBlocks.length !== 0 || parsed.sentPrompt !== parsed.positivePrompt) : (parsed.fieldMapping.negative !== 'prompt:negative-block' || sentNegativePrompt !== null || negativeBlocks.length !== (negativePrompt ? 1 : 0) || (negativePrompt ? !parsed.sentPrompt.endsWith(`负向约束（用户原文）：${negativePrompt}`) : parsed.sentPrompt !== parsed.positivePrompt))) throw fullFrameError('FULL_FRAME_NEGATIVE_MAPPING_INVALID');
  if ((parsed.styleLockRevision === null) !== (parsed.styleLockStatus === 'missing') || (parsed.styleLockRevision === null && parsed.styleRules.length)) throw fullFrameError('FULL_FRAME_STYLE_BINDING_INVALID');
  const { revision, ...core } = parsed; if (revision !== workspaceHash(core)) throw fullFrameError('FULL_FRAME_PROMPT_REVISION_INVALID');
  return parsed;
}

export function parseFullFrameReferenceBindings(value: unknown, path = '$', outputKind: 'full-character-frame' | 'full-weapon' = 'full-character-frame'): FullFrameReferenceBinding[] {
  const parsed = arrayOf(value, path, (entry, entryPath) => {
    const source = record(entry, entryPath); const hasAdditionalSourceRevisions = Object.hasOwn(source, 'additionalSourceRevisions'); exactKeys(source, ['artifactRef','sha256','role','sourceRevision','responsibility', ...(hasAdditionalSourceRevisions ? ['additionalSourceRevisions'] : [])], entryPath);
    const role = enumeration(source.role, FULL_FRAME_REFERENCE_ROLES, `${entryPath}.role`);
    const responsibility = enumeration(source.responsibility, ['new-character-identity','pose-perspective-boundary','drawing-style-only','pose-perspective-and-drawing-style','whole-weapon-boundary','whole-weapon-and-drawing-style'] as const, `${entryPath}.responsibility`);
    const sha256 = hash(source.sha256, `${entryPath}.sha256`); const artifactRef = text(source.artifactRef, `${entryPath}.artifactRef`);
    const expectedResponsibility = ({ identity: 'new-character-identity', 'pose-structure': 'pose-perspective-boundary', style: 'drawing-style-only', 'pose-structure-style': 'pose-perspective-and-drawing-style', 'weapon-structure': 'whole-weapon-boundary', 'weapon-structure-style': 'whole-weapon-and-drawing-style' } as const)[role];
    const additionalSourceRevisions = hasAdditionalSourceRevisions ? arrayOf(source.additionalSourceRevisions, `${entryPath}.additionalSourceRevisions`, (value, valuePath) => hash(value, valuePath)) : undefined;
    if (artifactRef !== `cas:${sha256}` || responsibility !== expectedResponsibility || (role === 'pose-structure-style' || role === 'weapon-structure-style') !== Boolean(additionalSourceRevisions?.length) || (additionalSourceRevisions && (new Set(additionalSourceRevisions).size !== additionalSourceRevisions.length || canonicalJson(additionalSourceRevisions) !== canonicalJson([...additionalSourceRevisions].sort(compareUnicodeCodePoints))))) throw fullFrameError('FULL_FRAME_REFERENCE_BINDING_INVALID');
    return { artifactRef, sha256, role, sourceRevision: hash(source.sourceRevision, `${entryPath}.sourceRevision`), ...(additionalSourceRevisions ? { additionalSourceRevisions } : {}), responsibility };
  });
  if (new Set(parsed.map((entry) => entry.artifactRef)).size !== parsed.length) throw fullFrameError('FULL_FRAME_REFERENCE_DUPLICATE');
  const structureRoles = outputKind === 'full-weapon' ? ['weapon-structure', 'weapon-structure-style'] : ['pose-structure', 'pose-structure-style'];
  if (parsed.filter((entry) => structureRoles.includes(entry.role)).length !== 1 || parsed.some((entry) => entry.role.includes('structure') && !structureRoles.includes(entry.role))) throw fullFrameError('FULL_FRAME_POSE_REFERENCE_REQUIRED');
  return parsed;
}

export function fullFrameError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
export function fullFrameReferenceInstructions(bindings: FullFrameReferenceBinding[]): string[] {
  const meanings: Record<FullFrameReferenceRole, string> = {
    identity: '只提供新角色身份，动作服从动作参考，内容以用户描述为准',
    'pose-structure': '只提供动作、透视与构图边界，不继承旧角色身份、服装或武器',
    style: '只提供画法风格，不提供角色、武器、动作或组件位置',
    'pose-structure-style': '提供动作、透视与画法风格，不继承旧角色身份、服装或武器',
    'weapon-structure': '只提供独立完整装备的形态与透视边界，装备内容以用户描述为准',
    'weapon-structure-style': '提供独立完整装备的形态、透视与画法风格，装备内容以用户描述为准',
  };
  // Request artifact refs use the same canonical ordering as the actual adapter.
  return [...bindings].sort((a, b) => compareUnicodeCodePoints(a.artifactRef, b.artifactRef)).map((entry, index) => `参考图 ${index + 1}：${meanings[entry.role]}`);
}
function requiredText(value: string, code: string) { const parsed = optionalText(value, code); if (!parsed) throw fullFrameError(code); return parsed; }
function optionalText(value: string, code: string) { if (typeof value !== 'string' || /[\u0000]/u.test(value)) throw fullFrameError(code); return value; }
