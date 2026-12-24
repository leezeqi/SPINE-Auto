// Pure prompt preview & sent-prompt inspector helpers for one-click reskin.
// Runs through the exact same `compileWorkflowPrompt` + `reskinRolePosition` + `fitsReskinShape`
// rules as `prepareWorkflowGeneration`, guaranteeing zero drift between pre-generation preview and actual send.

import type { StaticTemplate } from '../template-index/staticTemplateContracts.ts';
import { compileWorkflowPrompt, parseFocusedRepaintContext, poseFacingOverridePrompt } from '../workflow-generation/prompts.ts';
import {
  fitsReskinShape,
  reskinRolePosition,
  type ReskinOutputKind,
} from '../workflow-generation/reskinReferenceShapes.ts';
import type { WorkflowReference } from '../workflow-generation/contracts.ts';
import { classifyParts } from './core/classify.ts';
import type {
  ReskinPartMode,
  ReskinRequest,
  ReskinRunRecord,
  SheetPlan,
} from './core/contracts.ts';
import { planDesignRequest } from './core/designSheet.ts';
import {
  EXPLODED_SIZE,
  FREE_SHEET_MAX_COUNT,
  freeSheetSlotNote,
} from './core/freePart.ts';
import { STUDIO_MID_GRAY_HEX } from './core/neuralMatting.ts';
import { planPoseRequest } from './core/poseImage.ts';
import {
  anchorPlan,
  hueWordsIn,
  latestCompletedSheetGroup,
  latestSheetGroup,
  poseDesignNote,
  producedRegionsOf,
  repaintPrompt,
} from './core/revisions.ts';
import {
  FREE_MIN_SHORT_SIDE,
  pickBackgroundColor,
  planSheets,
  SHEET_MAX_COUNT,
  type SheetPartSize,
} from './core/sheet.ts';
import { slotAlignmentSheetNote, type SlotAlignmentPlan } from './core/slotAlignment.ts';
import {
  isReskinStyleLockActive,
  resolveReskinStylePrompt,
  shouldAttachOriginalStyleAnchorForPose,
  shouldAttachOriginalStyleAnchorForSheet,
  type ReskinStylePresetId,
} from './core/stylePresets.ts';
import { buildSlotLabels, LABEL_BAND_PX } from './core/slotLabels.ts';
import {
  canReshapeWeaponInMode,
  estimateFirstGenerationSheets,
  firstGenerationSkippedWeapons,
  reshapedWeaponOf,
} from './requestPlan.ts';

export type ReskinReferenceRole =
  | 'reskin-target-character'
  | 'reskin-target-weapon'
  | 'reskin-part-reference'
  | 'reskin-design-sheet'
  | 'reskin-pose-image'
  | 'reskin-assembly-guide'
  | 'reskin-mannequin-guide'
  | 'reskin-parts-sheet'
  | 'reskin-weapon-canvas'
  | 'reskin-style-anchor';

const ROLE_SOURCE_KIND: Record<ReskinReferenceRole, WorkflowReference['sourceKind']> = {
  'reskin-target-character': 'uploaded',
  'reskin-target-weapon': 'uploaded',
  'reskin-part-reference': 'uploaded',
  'reskin-design-sheet': 'generated',
  'reskin-pose-image': 'generated',
  'reskin-assembly-guide': 'composed',
  'reskin-mannequin-guide': 'composed',
  'reskin-parts-sheet': 'composed',
  'reskin-weapon-canvas': 'composed',
  'reskin-style-anchor': 'composed',
};

export const RESKIN_ROLE_LABELS: Record<ReskinReferenceRole, string> = {
  'reskin-target-character': '角色参考图',
  'reskin-target-weapon': '武器参考图',
  'reskin-part-reference': '补充参考图',
  'reskin-design-sheet': '三视图',
  'reskin-pose-image': '同姿势角色图',
  'reskin-assembly-guide': '无五官灰阶模板姿态底图',
  'reskin-mannequin-guide': '无服装骨骼人偶姿态底图',
  'reskin-parts-sheet': '部件排版底图',
  'reskin-weapon-canvas': '武器握持定位画布',
  'reskin-style-anchor': '原始皮肤面部与画风锚点图',
};

export const RESKIN_OUTPUT_KIND_LABELS: Record<ReskinOutputKind, string> = {
  'reskin-design': '三视图',
  'reskin-pose': '同姿势图（按模板原图对齐）',
  'reskin-pose-master': '同姿势图（骨骼人偶对齐）',
  'reskin-sheet': '部件版（沿用模板轮廓）',
  'reskin-sheet-free': '部件版（1:1 槽位自由生成）',
  'reskin-weapon': '武器按参考图换形',
  'reskin-exploded': '整张自由拆件图',
  'reskin-appendages': '连续柔体与武器版',
  'reskin-paperdoll': '解剖展开躯干版',
};

export type ReskinPromptImageRoleItem = {
  /** 1-based index matching `Image 1`, `Image 2`, ... inside `finalPrompt`. */
  index: number;
  role: ReskinReferenceRole;
  label: string;
};

export type ReskinPromptPreviewItem = {
  id: string;
  /** Stable execution slot key (`'design'`, `'pose'`, `'sheet:0'`, `'weapon:0'`, `'repaint:sheet:0'`, `'repaint:weapon'`, `'exploded'`) for mapping user prompt overrides to actual requests. */
  slotKey?: string;
  /** Short tab/section label, e.g. `设定图` or `部件版 1（12 件）`. */
  tabLabel: string;
  /** Full descriptive title, e.g. `第 1 次请求 · 部件版 1（1:1 槽位自由生成，共 12 个部件）`. */
  title: string;
  outputKind: ReskinOutputKind;
  outputKindLabel: string;
  size: string;
  backgroundColor: string;
  /** True when the exact chroma-key background color will be picked after an earlier step's image is generated or decoded. */
  backgroundApproximate?: boolean;
  images: ReskinPromptImageRoleItem[];
  /** Dynamic user note + kept design note + per-sheet slot anti-duplication note injected into `finalPrompt`. */
  userInstruction: string;
  /** Verbatim `finalPrompt` string sent in the API payload (`prompt: frozen.finalPrompt`). */
  finalPrompt: string;
  /** Regions drawn on this sheet/weapon request (empty for design/pose/exploded). */
  regions?: string[];
  status?: 'upcoming' | ' deferred' | 'sending' | 'sent' | 'failed' | 'cancelled';
  modelLabel?: string | null;
};

const DEFAULT_PREVIEW_BG = '#22d922';

/** Capsule skeleton mannequin (`reskin-pose-master`) is reserved strictly for `pipelineVersion === 2`; 1:1 pipelines use the desaturated faceless template pose guide (`reskin-pose`). */
export function usesMannequinPoseGuide(options: {
  pipelineVersion?: number | null;
  partMode?: ReskinPartMode | null;
}): boolean {
  return options.pipelineVersion === 2;
}

/** Collects deduplicated non-empty pose redraw notes previously submitted for the active design sheet. */
export function collectPriorPoseNotes(
  record: Pick<ReskinRunRecord, 'requests' | 'design'>,
  upToIndex = record.requests.length,
): string[] {
  const seen = new Set<string>();
  const notes: string[] = [];
  const activeDesign = record.design ?? null;
  for (let i = 0; i < Math.min(upToIndex, record.requests.length); i += 1) {
    const req = record.requests[i];
    if (!req || req.kind !== 'pose' || req.uploaded || req.hidden) continue;
    if ((req.design ?? null) !== activeDesign) continue;
    const trimmed = req.note.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    notes.push(trimmed);
  }
  return notes;
}

/** Shared early-step (`design` / `pose`) user prompt builder used by both `runner.ts` and UI previews. */
export function buildEarlyUserPrompt(
  step: 'design' | 'pose',
  userPrompt: string,
  note: string,
  designNote = '',
): string {
  const keptDesignNote = step === 'pose' ? poseDesignNote(designNote) : designNote.trim();
  return [
    userPrompt.trim(),
    keptDesignNote ? `设定图已经按这个要求改过，要保持：${keptDesignNote}` : '',
    note.trim() ? `修改要求：${note.trim()}` : '',
  ].filter(Boolean).join('\n');
}

function roleLabelForOutputKind(outputKind: ReskinOutputKind, role: ReskinReferenceRole): string {
  if ((outputKind === 'reskin-pose' || outputKind === 'reskin-pose-master') && role === 'reskin-pose-image') {
    return '待局部修改的当前同姿势图';
  }
  return RESKIN_ROLE_LABELS[role] ?? role;
}

/** Compiles the exact `finalPrompt` and sorted `Image 1..N` role list for one reskin request. */
export function compileReskinPreviewPrompt(input: {
  outputKind: ReskinOutputKind;
  roles: readonly ReskinReferenceRole[];
  userPrompt: string;
  width: number;
  height: number;
  backgroundColor: string;
  stylePresetId?: ReskinStylePresetId | null;
  stylePrompt?: string | null;
}): { finalPrompt: string; images: ReskinPromptImageRoleItem[] } {
  const sortedRoles = [...input.roles].sort(
    (a, b) => reskinRolePosition(input.outputKind, a) - reskinRolePosition(input.outputKind, b),
  );
  const references: WorkflowReference[] = sortedRoles.map((role, idx) => ({
    imageId: `preview-${idx + 1}`,
    version: 'v1',
    sha256: `sha256-${String(idx + 1).padStart(64, '0')}`,
    roles: [role],
    sourceKind: ROLE_SOURCE_KIND[role],
    artifactRef: 'pending',
  }));
  if (!fitsReskinShape(input.outputKind, references)) {
    throw new Error(`WORKFLOW_RESKIN_REFERENCES_INVALID:${input.outputKind}:${sortedRoles.join(',')}`);
  }
  const bg = /^#[a-f0-9]{6}$/iu.test(input.backgroundColor) ? input.backgroundColor : DEFAULT_PREVIEW_BG;
  const repaintCtx = parseFocusedRepaintContext(input.outputKind, input.userPrompt, sortedRoles);
  const reskinStylePrompt = resolveReskinStylePrompt({
    stylePresetId: input.stylePresetId,
    stylePrompt: input.stylePrompt,
    outputKind: input.outputKind,
    isPartRepaint: repaintCtx.isFocusedRepaint,
    hasHeadSlot: repaintCtx.hasHeadSlot,
  });
  const finalPrompt = compileWorkflowPrompt({
    outputKind: input.outputKind,
    userPrompt: input.userPrompt,
    correctionPrompt: '',
    ...(reskinStylePrompt ? { reskinStylePrompt } : {}),
    richness: 'standard',
    handheldScope: 'include',
    parameters: {
      size: `${input.width}x${input.height}`,
      background: 'solid',
      backgroundColor: bg,
      quality: 'auto',
    },
    references,
  });
  const images: ReskinPromptImageRoleItem[] = sortedRoles.map((role, idx) => ({
    index: idx + 1,
    role,
    label: roleLabelForOutputKind(input.outputKind, role),
  }));
  return { finalPrompt, images };
}

function sheetRolesForContext(options: {
  hasPose: boolean;
  poseEqualsCharacter?: boolean;
  hasDesign: boolean;
  extraRole?: 'reskin-part-reference' | 'reskin-style-anchor' | null;
}): ReskinReferenceRole[] {
  const roles: ReskinReferenceRole[] = ['reskin-parts-sheet'];
  if (options.hasPose && !options.poseEqualsCharacter) {
    roles.push('reskin-pose-image', 'reskin-design-sheet');
  } else {
    roles.push(
      options.hasDesign ? 'reskin-design-sheet' : 'reskin-target-character',
      'reskin-assembly-guide',
    );
  }
  if (options.extraRole) roles.push(options.extraRole);
  return roles;
}

function weaponRolesForContext(options: {
  hasWeaponPicture: boolean;
  hasDesign: boolean;
}): ReskinReferenceRole[] {
  return [
    'reskin-weapon-canvas',
    ...(options.hasWeaponPicture ? ['reskin-target-weapon' as const] : []),
    options.hasDesign ? 'reskin-design-sheet' : 'reskin-target-character',
    'reskin-assembly-guide',
  ];
}

/**
 * Builds the pre-submission prompt preview list for the Composer (Single or Batch item):
 * - When `autoAdvance` is false: returns the immediate request that clicking Start will send
 *   (or, when Start only lays out Step ① locally, previews the upcoming Step ① sheet/weapon prompts marked accordingly).
 * - When `autoAdvance` is true: returns every request in the automatic pipeline in execution order
 *   (Design -> Pose -> Sheets 1..N -> Weapon) so the user can inspect all steps before clicking Start.
 */
export function buildComposerPromptPreviews(input: {
  template: StaticTemplate | null;
  userPrompt: string;
  partMode: ReskinPartMode;
  withDesign: boolean;
  autoAdvance: boolean;
  hasWeaponReference: boolean;
  hasOwnDesign?: boolean;
  hasOwnPose?: boolean;
  /** True when the user uploaded BOTH a primary character reference portrait AND a distinct `own.design` sheet. */
  hasSeparateCharacterAndDesign?: boolean;
  /** True when the user gave ONLY `own.pose` without a separate character/design image (`pose.sha256 === character.sha256`). */
  poseIsOnlyReference?: boolean;
  /** Decoded chroma-key background hex for the first request when already computed from uploaded image(s). */
  initialBackgroundColor?: string | null;
  stylePresetId?: ReskinStylePresetId | null;
  stylePrompt?: string | null;
}): {
  immediateSend: boolean;
  items: ReskinPromptPreviewItem[];
} {
  const cleanPrompt = input.userPrompt.trim();
  const hasOwnDesign = Boolean(input.hasOwnDesign);
  const hasOwnPose = Boolean(input.hasOwnPose);
  const styleActive = isReskinStyleLockActive(input.stylePresetId, input.stylePrompt);
  const canWeapon = input.template ? canReshapeWeaponInMode(input.template, input.partMode) : false;
  const hasWeaponRef = Boolean(input.hasWeaponReference && canWeapon);
  const firstBg = input.initialBackgroundColor && /^#[a-f0-9]{6}$/iu.test(input.initialBackgroundColor)
    ? input.initialBackgroundColor
    : DEFAULT_PREVIEW_BG;
  const firstBgApprox = !input.initialBackgroundColor;

  const startAtDesign = input.withDesign && !hasOwnDesign && !hasOwnPose;
  const startAtPose = input.withDesign && hasOwnDesign && !hasOwnPose;

  const items: ReskinPromptPreviewItem[] = [];

  if (startAtDesign) {
    const plan = planDesignRequest(firstBg);
    const roles: ReskinReferenceRole[] = [
      'reskin-target-character',
      ...(hasWeaponRef ? ['reskin-target-weapon' as const] : []),
    ];
    const compiled = compileReskinPreviewPrompt({
      outputKind: 'reskin-design',
      roles,
      userPrompt: cleanPrompt,
      width: plan.width,
      height: plan.height,
      backgroundColor: plan.backgroundColor,
      stylePresetId: input.stylePresetId,
      stylePrompt: input.stylePrompt,
    });
    items.push({
      id: 'composer-design',
      slotKey: 'design',
      tabLabel: '三视图',
      title: `三视图${hasWeaponRef ? '（+ 右侧独立武器）' : '（空手无武器）'}`,
      outputKind: 'reskin-design',
      outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-design'],
      size: `${plan.width}×${plan.height}`,
      backgroundColor: plan.backgroundColor,
      backgroundApproximate: firstBgApprox,
      images: compiled.images,
      userInstruction: cleanPrompt,
      finalPrompt: compiled.finalPrompt,
      status: 'upcoming',
    });
    if (!input.autoAdvance) {
      return { immediateSend: true, items };
    }
  }

  if (startAtPose || (startAtDesign && input.autoAdvance)) {
    const poseBg = startAtPose ? firstBg : DEFAULT_PREVIEW_BG;
    const poseBgApprox = startAtPose ? firstBgApprox : true;
    const plan = planPoseRequest(poseBg);
    const useMannequin = usesMannequinPoseGuide({ partMode: input.partMode });
    const poseKind: ReskinOutputKind = useMannequin ? 'reskin-pose-master' : 'reskin-pose';
    const attachPoseStyleAnchor = shouldAttachOriginalStyleAnchorForPose({
      styleLockActive: styleActive,
      hasAiDesign: startAtDesign,
      hasSeparateOriginalCharacter: Boolean(input.hasSeparateCharacterAndDesign),
      hasExtraReference: false,
    });
    const roles: ReskinReferenceRole[] = [
      useMannequin ? 'reskin-mannequin-guide' : 'reskin-assembly-guide',
      'reskin-design-sheet',
      ...(attachPoseStyleAnchor ? ['reskin-style-anchor' as const] : []),
    ];
    const facingOverride = poseFacingOverridePrompt(input.template?.custom?.rigProfile?.facing);
    const poseUserPrompt = [buildEarlyUserPrompt('pose', cleanPrompt, '', ''), facingOverride].filter(Boolean).join('\n');
    const compiled = compileReskinPreviewPrompt({
      outputKind: poseKind,
      roles,
      userPrompt: poseUserPrompt,
      width: plan.width,
      height: plan.height,
      backgroundColor: plan.backgroundColor,
      stylePresetId: input.stylePresetId,
      stylePrompt: input.stylePrompt,
    });
    items.push({
      id: 'composer-pose',
      slotKey: 'pose',
      tabLabel: '同姿势图',
      title: RESKIN_OUTPUT_KIND_LABELS[poseKind],
      outputKind: poseKind,
      outputKindLabel: RESKIN_OUTPUT_KIND_LABELS[poseKind],
      size: `${plan.width}×${plan.height}`,
      backgroundColor: plan.backgroundColor,
      backgroundApproximate: poseBgApprox,
      images: compiled.images,
      userInstruction: poseUserPrompt,
      finalPrompt: compiled.finalPrompt,
      status: 'upcoming',
    });
    if (!input.autoAdvance) {
      return { immediateSend: true, items };
    }
  }

  // Sheets (+ optional dedicated weapon request) — either direct start or trailing steps of autoAdvance.
  if (input.template) {
    const skip = firstGenerationSkippedWeapons(input.template, input.partMode, hasWeaponRef);
    const sheetPlans = estimateFirstGenerationSheets(
      input.template,
      input.partMode,
      skip.size ? skip : undefined,
    );
    const willHaveDesign = hasOwnDesign || startAtDesign;
    const willHavePose = hasOwnPose || startAtDesign || startAtPose;
    const willHaveAiDesignOrPose = startAtDesign || startAtPose;
    const sheetBg = !startAtDesign && !startAtPose ? firstBg : DEFAULT_PREVIEW_BG;
    const sheetBgApprox = !startAtDesign && !startAtPose ? firstBgApprox : true;
    const outputKind: ReskinOutputKind = input.partMode === 'free' ? 'reskin-sheet-free' : 'reskin-sheet';

    sheetPlans.forEach((plan, index) => {
      const slotNote = outputKind === 'reskin-sheet-free' ? freeSheetSlotNote(plan) : '';
      const promptText = [cleanPrompt, slotNote].filter(Boolean).join('\n');
      const baseExtraRole = index > 0 ? 'reskin-style-anchor' : null;
      const extraRole = shouldAttachOriginalStyleAnchorForSheet({
        styleLockActive: styleActive,
        hasAiDesignOrPose: willHaveAiDesignOrPose,
        existingExtraRole: baseExtraRole,
      })
        ? 'reskin-style-anchor'
        : baseExtraRole;
      const roles = sheetRolesForContext({
        hasPose: willHavePose,
        poseEqualsCharacter: Boolean(hasOwnPose && input.poseIsOnlyReference && !willHaveDesign),
        hasDesign: willHaveDesign,
        extraRole,
      });
      const compiled = compileReskinPreviewPrompt({
        outputKind,
        roles,
        userPrompt: promptText,
        width: plan.width,
        height: plan.height,
        backgroundColor: sheetBg,
        stylePresetId: input.stylePresetId,
        stylePrompt: input.stylePrompt,
      });
      const regions = plan.slots.map((s) => s.regionName);
      items.push({
        id: `composer-sheet-${index + 1}`,
        slotKey: `sheet:${index}`,
        tabLabel: sheetPlans.length > 1 ? `部件版 ${index + 1}` : '部件版',
        title: `部件版 ${index + 1}（${RESKIN_OUTPUT_KIND_LABELS[outputKind]} · ${regions.length} 个部件）`,
        outputKind,
        outputKindLabel: RESKIN_OUTPUT_KIND_LABELS[outputKind],
        size: `${plan.width}×${plan.height}`,
        backgroundColor: sheetBg,
        backgroundApproximate: sheetBgApprox,
        images: compiled.images,
        userInstruction: promptText,
        finalPrompt: compiled.finalPrompt,
        regions,
        status: 'upcoming',
      });
    });

    const reshapedWeapon = hasWeaponRef ? reshapedWeaponOf(input.template) : null;
    if (reshapedWeapon) {
      const roles = weaponRolesForContext({
        hasWeaponPicture: true,
        hasDesign: willHaveDesign,
      });
      const compiled = compileReskinPreviewPrompt({
        outputKind: 'reskin-weapon',
        roles,
        userPrompt: cleanPrompt,
        width: 1024,
        height: 1024,
        backgroundColor: sheetBg,
        stylePresetId: input.stylePresetId,
        stylePrompt: input.stylePrompt,
      });
      items.push({
        id: 'composer-weapon',
        slotKey: 'weapon:0',
        tabLabel: '武器换形',
        title: `武器按参考图换形（${reshapedWeapon}）`,
        outputKind: 'reskin-weapon',
        outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-weapon'],
        size: '1024×1024',
        backgroundColor: sheetBg,
        backgroundApproximate: true,
        images: compiled.images,
        userInstruction: cleanPrompt,
        finalPrompt: compiled.finalPrompt,
        regions: [reshapedWeapon],
        status: 'upcoming',
      });
    }
  }

  return {
    immediateSend: input.autoAdvance || startAtDesign || startAtPose,
    items,
  };
}

/** Previews the exact prompt that clicking `再画一次` on the Design step will send. */
export function buildDesignStepPromptPreview(input: {
  record: ReskinRunRecord;
  note: string;
  hasExtraReference: boolean;
  /** True if the uploaded extra reference image has the exact same SHA-256 as character or weapon image. */
  extraReferenceDuplicate?: boolean;
  backgroundColor?: string | null;
}): ReskinPromptPreviewItem {
  const previous = input.record.requests.filter((r) => r.kind === 'design').at(-1);
  const defaultBg = input.record.pipelineVersion === 2 ? STUDIO_MID_GRAY_HEX : DEFAULT_PREVIEW_BG;
  const bg = input.backgroundColor ?? previous?.plan.backgroundColor ?? defaultBg;
  const plan = planDesignRequest(bg);
  const userInstruction = buildEarlyUserPrompt('design', input.record.userPrompt, input.note, '');
  const roles: ReskinReferenceRole[] = [
    'reskin-target-character',
    ...(input.record.hasWeaponReference ? ['reskin-target-weapon' as const] : []),
    ...(input.hasExtraReference && !input.extraReferenceDuplicate ? ['reskin-part-reference' as const] : []),
  ];
  const compiled = compileReskinPreviewPrompt({
    outputKind: 'reskin-design',
    roles,
    userPrompt: userInstruction,
    width: plan.width,
    height: plan.height,
    backgroundColor: plan.backgroundColor,
    stylePresetId: input.record.stylePresetId,
    stylePrompt: input.record.stylePrompt,
  });
  return {
    id: 'step-design-next',
    slotKey: 'design',
    tabLabel: '即将发送（重画三视图）',
    title: '再画一次三视图 · 即将发送的提示词',
    outputKind: 'reskin-design',
    outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-design'],
    size: `${plan.width}×${plan.height}`,
    backgroundColor: plan.backgroundColor,
    backgroundApproximate: Boolean(input.hasExtraReference && !input.backgroundColor),
    images: compiled.images,
    userInstruction,
    finalPrompt: compiled.finalPrompt,
    status: 'upcoming',
  };
}

/** Previews the exact prompt that clicking `生成同姿势图` or `再画一次` on the Pose step will send. */
export function buildPoseStepPromptPreview(input: {
  record: ReskinRunRecord;
  note: string;
  hasExtraReference: boolean;
  extraReferenceDuplicate?: boolean;
  hasSeparateOriginalCharacter?: boolean;
  backgroundColor?: string | null;
  isRedraw?: boolean;
  /** When set (`>= 0`), attaches that received pose version as `reskin-pose-image` (`图2`) for local editing instead of blind full regeneration. */
  basePoseIndex?: number | null;
}): ReskinPromptPreviewItem {
  const { record } = input;
  const defaultBg = record.pipelineVersion === 2 ? STUDIO_MID_GRAY_HEX : DEFAULT_PREVIEW_BG;
  const lastPose = record.requests.filter((r) => r.kind === 'pose').at(-1);
  const lastDesign = record.design != null ? record.requests[record.design] : null;
  const bg = input.backgroundColor ?? lastPose?.plan.backgroundColor ?? lastDesign?.plan.backgroundColor ?? defaultBg;
  const plan = planPoseRequest(bg);
  const designNote = record.design != null ? (record.requests[record.design]?.note ?? '') : '';
  const userInstruction = buildEarlyUserPrompt('pose', record.userPrompt, input.note, designNote);
  const useMannequin = usesMannequinPoseGuide(record);
  const outputKind: ReskinOutputKind = useMannequin ? 'reskin-pose-master' : 'reskin-pose';
  const hasBasePose = input.basePoseIndex != null
    && record.requests[input.basePoseIndex]?.kind === 'pose'
    && record.requests[input.basePoseIndex]?.status === 'received';
  const hasExtraRef = Boolean(input.hasExtraReference && !input.extraReferenceDuplicate);
  const attachPoseStyleAnchor = shouldAttachOriginalStyleAnchorForPose({
    styleLockActive: isReskinStyleLockActive(record.stylePresetId, record.stylePrompt),
    hasAiDesign: record.design != null && !record.requests[record.design]?.uploaded,
    hasSeparateOriginalCharacter: Boolean(input.hasSeparateOriginalCharacter ?? record.hasSeparateOriginalCharacter),
    hasExtraReference: hasExtraRef,
  });
  const trailingRole: ReskinReferenceRole[] = hasExtraRef
    ? ['reskin-part-reference']
    : attachPoseStyleAnchor
      ? ['reskin-style-anchor']
      : [];
  const roles: ReskinReferenceRole[] = useMannequin
    ? [
      'reskin-mannequin-guide',
      ...(hasBasePose ? ['reskin-pose-image' as const] : []),
      record.design != null ? 'reskin-design-sheet' : 'reskin-target-character',
      ...trailingRole,
    ]
    : [
      'reskin-assembly-guide',
      ...(hasBasePose ? ['reskin-pose-image' as const] : []),
      'reskin-design-sheet',
      ...trailingRole,
    ];
  const compiled = compileReskinPreviewPrompt({
    outputKind,
    roles,
    userPrompt: userInstruction,
    width: plan.width,
    height: plan.height,
    backgroundColor: plan.backgroundColor,
    stylePresetId: record.stylePresetId,
    stylePrompt: record.stylePrompt,
  });
  const modeLabel = hasBasePose ? '局部微调当前同姿势图' : input.isRedraw ? '彻底重抽同姿势图' : '生成同姿势图';
  return {
    id: 'step-pose-next',
    slotKey: 'pose',
    tabLabel: `即将发送（${modeLabel}）`,
    title: `${modeLabel} · 即将发送的提示词`,
    outputKind,
    outputKindLabel: RESKIN_OUTPUT_KIND_LABELS[outputKind],
    size: `${plan.width}×${plan.height}`,
    backgroundColor: plan.backgroundColor,
    backgroundApproximate: !input.backgroundColor,
    images: compiled.images,
    userInstruction,
    finalPrompt: compiled.finalPrompt,
    status: 'upcoming',
  };
}

/**
 * Previews the exact prompt(s) for every request in the active wave at Step ① (`checkpoint === 'sheets'`).
 * Because sheets and weapon canvas are already laid out in `record.requests`, canvas sizes, background hexes,
 * slot labels, and `freeSheetSlotNote` match `generateReskinRun` 100% byte-for-byte.
 */
export function buildSheetsStepPromptPreviews(input: {
  record: ReskinRunRecord;
  template: StaticTemplate;
  /** True only when `record.pose != null` and the pose blob has the exact same SHA-256 as the character/design blob. */
  poseEqualsCharacter?: boolean;
}): ReskinPromptPreviewItem[] {
  const { record, template } = input;
  const activeWave = latestSheetGroup(record.requests);
  const waveSheets = record.requests
    .map((request, index) => ({ request, index }))
    .filter(({ request }) => request.kind === 'sheet' && request.group === activeWave);
  const waveWeapons = record.requests
    .map((request, index) => ({ request, index }))
    .filter(({ request }) => request.kind === 'weapon' && request.group === activeWave);
  const allSheetsReceived = waveSheets.length > 0 && waveSheets.every(({ request }) => request.status === 'received');

  const items: ReskinPromptPreviewItem[] = [];
  const hasPose = record.pose != null;
  const hasDesign = record.design != null;
  const styleActive = isReskinStyleLockActive(record.stylePresetId, record.stylePrompt);
  const hasAiDesignOrPose = Boolean(
    (record.design != null && !record.requests[record.design]?.uploaded)
    || (record.pose != null && !record.requests[record.pose]?.uploaded),
  );

  waveSheets.forEach(({ request, index }, position) => {
    if (!allSheetsReceived && request.status === 'received') return;
    const plan = request.plan;
    const regions = producedRegionsOf(request);
    if (request.dualDomainKind === 'appendages') {
      const roles: ReskinReferenceRole[] = [
        'reskin-parts-sheet',
        'reskin-pose-image',
        hasDesign ? 'reskin-design-sheet' : 'reskin-target-character',
        ...(record.hasWeaponReference ? ['reskin-target-weapon' as const] : []),
      ];
      const compiled = compileReskinPreviewPrompt({
        outputKind: 'reskin-appendages',
        roles,
        userPrompt: record.userPrompt,
        width: plan.width,
        height: plan.height,
        backgroundColor: plan.backgroundColor,
        stylePresetId: record.stylePresetId,
        stylePrompt: record.stylePrompt,
      });
      items.push({
        id: `sheet-req-${index}`,
        slotKey: `sheet:${position}`,
        tabLabel: `柔体/武器版`,
        title: `部件版 ${position + 1}（连续柔体与武器版 · ${regions.length} 个部件）`,
        outputKind: 'reskin-appendages',
        outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-appendages'],
        size: `${plan.width}×${plan.height}`,
        backgroundColor: plan.backgroundColor,
        images: compiled.images,
        userInstruction: record.userPrompt,
        finalPrompt: compiled.finalPrompt,
        regions,
        status: 'upcoming',
      });
      return;
    }
    if (request.dualDomainKind === 'paperdoll') {
      const hasPrevPd = waveSheets.slice(0, position).some((s) => s.request.dualDomainKind === 'paperdoll');
      const usePdAnchor = hasPrevPd || shouldAttachOriginalStyleAnchorForSheet({
        styleLockActive: styleActive,
        hasAiDesignOrPose,
        existingExtraRole: null,
      });
      const roles: ReskinReferenceRole[] = [
        'reskin-parts-sheet',
        'reskin-pose-image',
        hasDesign ? 'reskin-design-sheet' : 'reskin-target-character',
        ...(usePdAnchor ? ['reskin-style-anchor' as const] : []),
      ];
      const compiled = compileReskinPreviewPrompt({
        outputKind: 'reskin-paperdoll',
        roles,
        userPrompt: record.userPrompt,
        width: plan.width,
        height: plan.height,
        backgroundColor: plan.backgroundColor,
        stylePresetId: record.stylePresetId,
        stylePrompt: record.stylePrompt,
      });
      items.push({
        id: `sheet-req-${index}`,
        slotKey: `sheet:${position}`,
        tabLabel: `解剖版 ${(request.dualDomainSheetIndex ?? 0) + 1}`,
        title: `部件版 ${position + 1}（解剖展开躯干版 · ${regions.length} 个部件）`,
        outputKind: 'reskin-paperdoll',
        outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-paperdoll'],
        size: `${plan.width}×${plan.height}`,
        backgroundColor: plan.backgroundColor,
        images: compiled.images,
        userInstruction: record.userPrompt,
        finalPrompt: compiled.finalPrompt,
        regions,
        status: 'upcoming',
      });
      return;
    }

    const outputKind: ReskinOutputKind = request.partMode === 'free' ? 'reskin-sheet-free' : 'reskin-sheet';
    const slotNote = outputKind === 'reskin-sheet-free'
      ? [freeSheetSlotNote(plan), slotAlignmentSheetNote(plan, record.slotAlignment)].filter(Boolean).join('\n')
      : '';
    const promptText = [record.userPrompt, slotNote].filter(Boolean).join('\n');
    const baseExtra = position > 0 ? 'reskin-style-anchor' : null;
    const extraRole = shouldAttachOriginalStyleAnchorForSheet({
      styleLockActive: styleActive,
      hasAiDesignOrPose,
      existingExtraRole: baseExtra,
    })
      ? 'reskin-style-anchor'
      : baseExtra;
    const roles = sheetRolesForContext({
      hasPose,
      poseEqualsCharacter: input.poseEqualsCharacter,
      hasDesign,
      extraRole,
    });
    const compiled = compileReskinPreviewPrompt({
      outputKind,
      roles,
      userPrompt: promptText,
      width: plan.width,
      height: plan.height,
      backgroundColor: plan.backgroundColor,
      stylePresetId: record.stylePresetId,
      stylePrompt: record.stylePrompt,
    });
    items.push({
      id: `sheet-req-${index}`,
      slotKey: `sheet:${position}`,
      tabLabel: waveSheets.length > 1 ? `部件版 ${position + 1}` : '部件版',
      title: `部件版 ${position + 1}（${RESKIN_OUTPUT_KIND_LABELS[outputKind]} · ${regions.length} 个部件）`,
      outputKind,
      outputKindLabel: RESKIN_OUTPUT_KIND_LABELS[outputKind],
      size: `${plan.width}×${plan.height}`,
      backgroundColor: plan.backgroundColor,
      images: compiled.images,
      userInstruction: promptText,
      finalPrompt: compiled.finalPrompt,
      regions,
      status: 'upcoming',
    });
  });

  if (waveWeapons.length > 0) {
    waveWeapons.forEach(({ request, index }, offset) => {
      if (!allSheetsReceived && request.status !== 'pending' && request.status !== 'sent') return;
      const plan = request.plan;
      const regions = producedRegionsOf(request);
      const roles = weaponRolesForContext({
        hasWeaponPicture: Boolean(record.hasWeaponReference),
        hasDesign,
      });
      const compiled = compileReskinPreviewPrompt({
        outputKind: 'reskin-weapon',
        roles,
        userPrompt: record.userPrompt,
        width: plan.width,
        height: plan.height,
        backgroundColor: plan.backgroundColor,
        stylePresetId: record.stylePresetId,
        stylePrompt: record.stylePrompt,
      });
      items.push({
        id: `weapon-req-${index}`,
        slotKey: `weapon:${offset}`,
        tabLabel: '武器换形',
        title: `武器按参考图换形（${regions.join('、') || reshapedWeaponOf(template) || 'weapon'}）`,
        outputKind: 'reskin-weapon',
        outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-weapon'],
        size: `${plan.width}×${plan.height}`,
        backgroundColor: plan.backgroundColor,
        images: compiled.images,
        userInstruction: record.userPrompt,
        finalPrompt: compiled.finalPrompt,
        regions,
        status: 'upcoming',
      });
    });
  } else if (allSheetsReceived && record.hasWeaponReference && reshapedWeaponOf(template)) {
    const weaponRegion = reshapedWeaponOf(template)!;
    const bg = waveSheets[0]?.request.plan.backgroundColor ?? DEFAULT_PREVIEW_BG;
    const roles = weaponRolesForContext({ hasWeaponPicture: true, hasDesign });
    const compiled = compileReskinPreviewPrompt({
      outputKind: 'reskin-weapon',
      roles,
      userPrompt: record.userPrompt,
      width: 1024,
      height: 1024,
      backgroundColor: bg,
      stylePresetId: record.stylePresetId,
      stylePrompt: record.stylePrompt,
    });
    items.push({
      id: 'weapon-req-regen',
      slotKey: 'weapon:0',
      tabLabel: '武器换形',
      title: `武器按参考图换形（${weaponRegion}）`,
      outputKind: 'reskin-weapon',
      outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-weapon'],
      size: '1024×1024',
      backgroundColor: bg,
      images: compiled.images,
      userInstruction: record.userPrompt,
      finalPrompt: compiled.finalPrompt,
      regions: [weaponRegion],
      status: 'upcoming',
    });
  }

  return items;
}

/** Shared pure prompt-text builder for focused repaint sheets (`reskin-sheet-free` & `reskin-sheet`), guaranteed identical across UI preview and runner send. */
export function buildRepaintSheetPromptText(input: {
  userPrompt: string;
  note: string;
  plan: SheetPlan;
  slotAlignment?: SlotAlignmentPlan | null;
  labels?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  hasPartReference: boolean;
  outputKind: ReskinOutputKind;
}): string {
  const baseText = repaintPrompt(input.userPrompt, input.note);
  if (input.outputKind !== 'reskin-sheet-free') return baseText;
  const labelOf = (regionName: string, slotLabel?: string): string => {
    if (slotLabel) return slotLabel;
    if (input.labels) {
      if ('get' in input.labels && typeof input.labels.get === 'function') {
        return input.labels.get(regionName) ?? '';
      }
      return (input.labels as Readonly<Record<string, string>>)[regionName] ?? '';
    }
    return '';
  };
  const scopedLabels = input.plan.slots.length > 0 && input.plan.slots.length <= 6
    ? [...new Set(input.plan.slots.map((s) => labelOf(s.regionName, s.label).trim()).filter(Boolean))]
    : [];
  const scopeLine = scopedLabels.length ? `【本次重画槽位：${scopedLabels.join('、')}】` : '';
  const hasEdit = Boolean(input.note.trim() || input.hasPartReference);
  const skipEditRegions = hasEdit ? new Set(input.plan.slots.map((s) => s.regionName)) : undefined;
  const slotNote = [
    freeSheetSlotNote(input.plan),
    slotAlignmentSheetNote(input.plan, input.slotAlignment, input.labels, skipEditRegions ? { skipEditRegions } : undefined),
  ].filter(Boolean).join('\n');
  return [baseText, scopeLine, slotNote].filter(Boolean).join('\n');
}

/** Previews the exact prompt(s) that `RepaintPanel` will send for the currently selected parts, mode, note, and optional reference. */
export function buildRepaintPromptPreviews(input: {
  record: ReskinRunRecord;
  template: StaticTemplate;
  selectedRegions: readonly string[];
  partMode: ReskinPartMode;
  note: string;
  hasPartReference: boolean;
  partReferenceDuplicate?: boolean;
  poseEqualsCharacter?: boolean;
  templateSizes: readonly SheetPartSize[];
  freeSizes: readonly SheetPartSize[];
  slotLabels?: Readonly<Record<string, string>>;
  backgroundColor?: string | null;
}): ReskinPromptPreviewItem[] {
  const { record, template, selectedRegions, partMode } = input;
  if (!selectedRegions.length) return [];

  const reshapable = reshapedWeaponOf(template);
  const weaponRegion = reshapable && selectedRegions.includes(reshapable) && (record.hasWeaponReference || input.hasPartReference)
    ? reshapable
    : null;
  const sheetRegions = selectedRegions.filter((region) => region !== weaponRegion);
  const chosenSet = new Set(sheetRegions);

  const fallbackBg = input.backgroundColor ?? pickBackgroundColor([], hueWordsIn(input.note));
  const bgApprox = !input.backgroundColor;

  const labelsMap = input.slotLabels
    ? new Map(Object.entries(input.slotLabels))
    : buildSlotLabels(template, classifyParts(template));

  const sizeList = partMode === 'free' ? input.freeSizes : input.templateSizes;
  const selectedSizes = sizeList.filter((entry) => chosenSet.has(entry.regionName));
  const plans: SheetPlan[] = selectedSizes.length
    ? planSheets(
      selectedSizes,
      fallbackBg,
      partMode === 'free' ? FREE_SHEET_MAX_COUNT : SHEET_MAX_COUNT,
      partMode === 'free'
        ? { labels: labelsMap, labelBand: LABEL_BAND_PX, minShortSide: FREE_MIN_SHORT_SIDE }
        : undefined,
    )
    : [];

  const completedGroup = latestCompletedSheetGroup(record.requests) ?? latestSheetGroup(record.requests);
  const allSheetRequests = record.requests.filter((r) => r.kind === 'sheet' && r.group === completedGroup);
  const sameModePlans = allSheetRequests.filter((r) => (r.partMode ?? 'template') === partMode).map((r) => r.plan);
  const allWavePlans = allSheetRequests.map((r) => r.plan);
  const hasStyleAnchor = plans.length > 0 && Boolean(
    anchorPlan(sameModePlans, sheetRegions, fallbackBg) ?? anchorPlan(allWavePlans, sheetRegions, fallbackBg),
  );

  const baseText = repaintPrompt(record.userPrompt, input.note);
  const hasPose = record.pose != null;
  const hasDesign = record.design != null;
  const styleActive = isReskinStyleLockActive(record.stylePresetId, record.stylePrompt);
  const hasAiDesignOrPose = Boolean(
    (record.design != null && !record.requests[record.design]?.uploaded)
    || (record.pose != null && !record.requests[record.pose]?.uploaded),
  );
  const items: ReskinPromptPreviewItem[] = [];

  plans.forEach((plan, index) => {
    const outputKind: ReskinOutputKind = partMode === 'free' ? 'reskin-sheet-free' : 'reskin-sheet';
    const hasCustomPartRef = Boolean(input.hasPartReference && !input.partReferenceDuplicate);
    const promptText = buildRepaintSheetPromptText({
      userPrompt: record.userPrompt,
      note: input.note,
      plan,
      slotAlignment: record.slotAlignment,
      labels: labelsMap,
      hasPartReference: hasCustomPartRef,
      outputKind,
    });
    const baseExtra: 'reskin-part-reference' | 'reskin-style-anchor' | null =
      hasCustomPartRef
        ? 'reskin-part-reference'
        : hasStyleAnchor
          ? 'reskin-style-anchor'
          : null;
    const extraRole = shouldAttachOriginalStyleAnchorForSheet({
      styleLockActive: styleActive,
      hasAiDesignOrPose,
      existingExtraRole: baseExtra,
    })
      ? 'reskin-style-anchor'
      : baseExtra;
    const roles = sheetRolesForContext({
      hasPose,
      poseEqualsCharacter: input.poseEqualsCharacter,
      hasDesign,
      extraRole,
    });
    const compiled = compileReskinPreviewPrompt({
      outputKind,
      roles,
      userPrompt: promptText,
      width: plan.width,
      height: plan.height,
      backgroundColor: plan.backgroundColor,
      stylePresetId: record.stylePresetId,
      stylePrompt: record.stylePrompt,
    });
    const regions = plan.slots.map((s) => s.regionName);
    items.push({
      id: `repaint-sheet-${index + 1}`,
      slotKey: `repaint:sheet:${index}`,
      tabLabel: plans.length > 1 ? `重画版 ${index + 1}` : '重画部件版',
      title: `局部重画${plans.length > 1 ? ` · 第 ${index + 1} 张` : ''}（${regions.length} 个部件：${regions.slice(0, 5).join('、')}${regions.length > 5 ? '…' : ''}）`,
      outputKind,
      outputKindLabel: RESKIN_OUTPUT_KIND_LABELS[outputKind],
      size: `${plan.width}×${plan.height}`,
      backgroundColor: plan.backgroundColor,
      backgroundApproximate: bgApprox,
      images: compiled.images,
      userInstruction: promptText,
      finalPrompt: compiled.finalPrompt,
      regions,
      status: 'upcoming',
    });
  });

  if (weaponRegion) {
    const roles = weaponRolesForContext({
      hasWeaponPicture: true,
      hasDesign,
    });
    const compiled = compileReskinPreviewPrompt({
      outputKind: 'reskin-weapon',
      roles,
      userPrompt: baseText,
      width: 1024,
      height: 1024,
      backgroundColor: fallbackBg,
      stylePresetId: record.stylePresetId,
      stylePrompt: record.stylePrompt,
    });
    items.push({
      id: 'repaint-weapon',
      slotKey: 'repaint:weapon',
      tabLabel: '重画武器',
      title: `局部重画 · 武器换形（${weaponRegion}）`,
      outputKind: 'reskin-weapon',
      outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-weapon'],
      size: '1024×1024',
      backgroundColor: fallbackBg,
      backgroundApproximate: bgApprox,
      images: compiled.images,
      userInstruction: baseText,
      finalPrompt: compiled.finalPrompt,
      regions: [weaponRegion],
      status: 'upcoming',
    });
  }

  return items;
}

/** Previews the exact prompt that `ExplodedPanel` will send before clicking `生成自由拆件图` / `再画一张拆件图`. */
export function buildExplodedPromptPreview(input: {
  record: ReskinRunRecord;
  note: string;
  hasExtraReference: boolean;
  extraReferenceDuplicate?: boolean;
  backgroundColor?: string | null;
}): ReskinPromptPreviewItem {
  const { record } = input;
  const lastExploded = record.requests.filter((r) => r.kind === 'exploded').at(-1);
  const lastSheet = record.requests.filter((r) => r.plan?.backgroundColor).at(-1);
  const defaultBg = record.pipelineVersion === 2 ? STUDIO_MID_GRAY_HEX : DEFAULT_PREVIEW_BG;
  const bg = input.backgroundColor ?? lastExploded?.plan.backgroundColor ?? lastSheet?.plan.backgroundColor ?? defaultBg;
  const userInstruction = [
    record.userPrompt.trim(),
    input.note.trim() ? `修改要求：${input.note.trim()}` : '',
  ].filter(Boolean).join('\n');
  const roles: ReskinReferenceRole[] = [
    record.design != null ? 'reskin-design-sheet' : 'reskin-target-character',
    ...(record.hasWeaponReference ? ['reskin-target-weapon' as const] : []),
    ...(input.hasExtraReference && !input.extraReferenceDuplicate ? ['reskin-part-reference' as const] : []),
  ];
  const compiled = compileReskinPreviewPrompt({
    outputKind: 'reskin-exploded',
    roles,
    userPrompt: userInstruction,
    width: EXPLODED_SIZE.width,
    height: EXPLODED_SIZE.height,
    backgroundColor: bg,
    stylePresetId: record.stylePresetId,
    stylePrompt: record.stylePrompt,
  });
  return {
    id: 'exploded-next',
    slotKey: 'exploded',
    tabLabel: '自由拆件图',
    title: '整张自由拆件图 · 即将发送的提示词',
    outputKind: 'reskin-exploded',
    outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-exploded'],
    size: `${EXPLODED_SIZE.width}×${EXPLODED_SIZE.height}`,
    backgroundColor: bg,
    backgroundApproximate: !input.backgroundColor,
    images: compiled.images,
    userInstruction,
    finalPrompt: compiled.finalPrompt,
    status: 'upcoming',
  };
}

function outputKindOfStoredRequest(record: ReskinRunRecord, request: ReskinRequest): ReskinOutputKind {
  if (request.kind === 'design') return 'reskin-design';
  if (request.kind === 'pose') {
    if (request.finalPrompt?.includes('anatomical mannequin') || request.finalPrompt?.includes('解剖骨骼人偶')) return 'reskin-pose-master';
    if (request.finalPrompt) return 'reskin-pose';
    return record.pipelineVersion === 2 || Boolean(request.mannequinPose) || Boolean(request.finalPrompt?.includes('解剖骨骼人偶'))
      ? 'reskin-pose-master'
      : 'reskin-pose';
  }
  if (request.kind === 'weapon') return 'reskin-weapon';
  if (request.kind === 'exploded') return 'reskin-exploded';
  if (request.dualDomainKind === 'appendages') return 'reskin-appendages';
  if (request.dualDomainKind === 'paperdoll') return 'reskin-paperdoll';
  return request.partMode === 'free' ? 'reskin-sheet-free' : 'reskin-sheet';
}

function describeStoredRequest(record: ReskinRunRecord, request: ReskinRequest, index: number, ordinal: number): { tabLabel: string; title: string } {
  const sameKindBefore = record.requests
    .slice(0, index + 1)
    .filter((r) => r.kind === request.kind && !r.uploaded && !r.hidden).length;
  if (request.kind === 'design') {
    return {
      tabLabel: `#${ordinal} 三视图${sameKindBefore > 1 ? ` (${sameKindBefore})` : ''}`,
      title: `第 ${ordinal} 次请求 · 三视图（第 ${sameKindBefore} 张）`,
    };
  }
  if (request.kind === 'pose') {
    return {
      tabLabel: `#${ordinal} 同姿势图${sameKindBefore > 1 ? ` (${sameKindBefore})` : ''}`,
      title: `第 ${ordinal} 次请求 · 同姿势图（第 ${sameKindBefore} 张）`,
    };
  }
  if (request.kind === 'weapon') {
    const regs = producedRegionsOf(request);
    return {
      tabLabel: `#${ordinal} 武器换形`,
      title: `第 ${ordinal} 次请求 · 武器按参考图换形${regs.length ? `（${regs.join('、')}）` : ''}`,
    };
  }
  if (request.kind === 'exploded') {
    return {
      tabLabel: `#${ordinal} 拆件图${sameKindBefore > 1 ? ` (${sameKindBefore})` : ''}`,
      title: `第 ${ordinal} 次请求 · 自由拆件图（第 ${sameKindBefore} 张）`,
    };
  }
  if (request.kind === 'repaint') {
    const regs = producedRegionsOf(request);
    return {
      tabLabel: `#${ordinal} 局部重画`,
      title: `第 ${ordinal} 次请求 · 局部重画（${regs.length} 个部件：${regs.slice(0, 5).join('、')}${regs.length > 5 ? '…' : ''}）`,
    };
  }
  const waveSheets = record.requests
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.kind === 'sheet' && r.group === request.group);
  const sheetNo = waveSheets.findIndex((entry) => entry.i === index) + 1;
  const regs = producedRegionsOf(request);
  return {
    tabLabel: `#${ordinal} 部件版 ${sheetNo || 1}`,
    title: `第 ${ordinal} 次请求 · 部件版 ${sheetNo || 1}（${regs.length} 个部件）`,
  };
}

/** Extracts `图1..N` (Chinese) or `Image 1..N` (historical English) role labels from a stored `finalPrompt`. */
function parseImagesFromFinalPrompt(finalPrompt: string, outputKind: ReskinOutputKind): ReskinPromptImageRoleItem[] {
  const items: ReskinPromptImageRoleItem[] = [];
  const cnMatches = [...finalPrompt.matchAll(/(?:^|\n)图(\d+)：([^\n。]+)/gu)];
  for (const m of cnMatches) {
    const idx = Number(m[1]);
    const body = m[2];
    let role: ReskinReferenceRole = 'reskin-target-character';
    if (body.includes('部件排版') || body.includes('连续柔体与武器画布') || body.includes('解剖拆件画布')) role = 'reskin-parts-sheet';
    else if (body.includes('新武器空白定位画布') || body.includes('空白定位画布')) role = 'reskin-weapon-canvas';
    else if (body.includes('骨骼人偶')) role = 'reskin-mannequin-guide';
    else if (body.includes('同姿势角色') || body.includes('同姿势母版') || body.includes('同姿势基线图')) role = 'reskin-pose-image';
    else if (body.includes('三视图设定图') || body.includes('目标角色设定图')) role = 'reskin-design-sheet';
    else if (body.includes('武器参考图')) role = 'reskin-target-weapon';
    else if (body.includes('用户上传')) role = 'reskin-part-reference';
    else if (body.includes('前序部件图') || body.includes('第 1 张已生成图') || body.includes('画风与笔触') || body.includes('面部与画风特写锚点图')) role = 'reskin-style-anchor';
    else if (body.includes('模板角色') || body.includes('拼装结构') || body.includes('模板部位方位') || body.includes('固定姿势底图')) role = 'reskin-assembly-guide';
    else if (outputKind === 'reskin-pose') role = idx === 1 ? 'reskin-assembly-guide' : 'reskin-design-sheet';
    if (!items.some((entry) => entry.index === idx)) {
      items.push({ index: idx, role, label: roleLabelForOutputKind(outputKind, role) });
    }
  }
  if (items.length > 0) return items.sort((a, b) => a.index - b.index);

  const enMatches = [...finalPrompt.matchAll(/\bImage\s+(\d+):\s+([^.]+)\./gu)];
  for (const m of enMatches) {
    const idx = Number(m[1]);
    const body = m[2];
    let role: ReskinReferenceRole = 'reskin-target-character';
    if (body.includes('parts sheet') || body.includes('appendages canvas') || body.includes('paper-doll parts canvas')) role = 'reskin-parts-sheet';
    else if (body.includes('empty canvas for the new weapon')) role = 'reskin-weapon-canvas';
    else if (body.includes('mannequin')) role = 'reskin-mannequin-guide';
    else if (body.includes('pose image') || body.includes('Pose Master')) role = 'reskin-pose-image';
    else if (body.includes('design sheet')) role = 'reskin-design-sheet';
    else if (body.includes('weapon image') || body.includes('authoritative weapon reference')) role = 'reskin-target-weapon';
    else if (body.includes("user's reference picture") || body.includes("user's extra")) role = 'reskin-part-reference';
    else if (body.includes('earlier repainted sheet') || body.includes('earlier newly drawn sheet') || body.includes('sheet 1 of the same paper-doll set')) role = 'reskin-style-anchor';
    else if (body.includes('template character') || body.includes('fit together') || body.includes('body position and facing direction')) role = 'reskin-assembly-guide';
    else if (outputKind === 'reskin-pose') role = idx === 1 ? 'reskin-assembly-guide' : 'reskin-design-sheet';
    if (!items.some((entry) => entry.index === idx)) {
      items.push({ index: idx, role, label: RESKIN_ROLE_LABELS[role] });
    }
  }
  return items.sort((a, b) => a.index - b.index);
}

function synthesizePromptForFakeRequest(
  record: ReskinRunRecord,
  request: ReskinRequest,
  requestIndex: number,
  outputKind: ReskinOutputKind,
): { finalPrompt: string; images: ReskinPromptImageRoleItem[] } | null {
  try {
    const hasDesign = record.design != null && record.design < requestIndex;
    const hasPose = record.pose != null && record.pose < requestIndex;
    const hasAiDesign = Boolean(hasDesign && !record.requests[record.design!]?.uploaded);
    const hasAiDesignOrPose = Boolean(
      hasAiDesign || (hasPose && !record.requests[record.pose!]?.uploaded),
    );
    const styleActive = isReskinStyleLockActive(record.stylePresetId, record.stylePrompt);
    let roles: ReskinReferenceRole[];
    let userPrompt = record.userPrompt.trim();
    if (outputKind === 'reskin-design') {
      roles = [
        'reskin-target-character',
        ...(record.hasWeaponReference ? ['reskin-target-weapon' as const] : []),
      ];
      userPrompt = buildEarlyUserPrompt('design', record.userPrompt, request.note, '');
    } else if (outputKind === 'reskin-pose-master') {
      const attachAnchor = shouldAttachOriginalStyleAnchorForPose({
        styleLockActive: styleActive,
        hasAiDesign,
        hasSeparateOriginalCharacter: Boolean(record.hasSeparateOriginalCharacter),
        hasExtraReference: false,
      });
      roles = [
        'reskin-mannequin-guide',
        ...(request.basePose != null ? ['reskin-pose-image' as const] : []),
        hasDesign ? 'reskin-design-sheet' : 'reskin-target-character',
        ...(attachAnchor ? ['reskin-style-anchor' as const] : []),
      ];
      const dNote = request.design != null ? (record.requests[request.design]?.note ?? '') : '';
      userPrompt = buildEarlyUserPrompt('pose', record.userPrompt, request.note, dNote);
    } else if (outputKind === 'reskin-pose') {
      const attachAnchor = shouldAttachOriginalStyleAnchorForPose({
        styleLockActive: styleActive,
        hasAiDesign,
        hasSeparateOriginalCharacter: Boolean(record.hasSeparateOriginalCharacter),
        hasExtraReference: false,
      });
      roles = [
        'reskin-assembly-guide',
        ...(request.basePose != null ? ['reskin-pose-image' as const] : []),
        'reskin-design-sheet',
        ...(attachAnchor ? ['reskin-style-anchor' as const] : []),
      ];
      const dNote = request.design != null ? (record.requests[request.design]?.note ?? '') : '';
      userPrompt = buildEarlyUserPrompt('pose', record.userPrompt, request.note, dNote);
    } else if (outputKind === 'reskin-weapon') {
      roles = weaponRolesForContext({
        hasWeaponPicture: Boolean(record.hasWeaponReference),
        hasDesign,
      });
      userPrompt = request.group > 0 && request.note ? repaintPrompt(record.userPrompt, request.note) : record.userPrompt.trim();
    } else if (outputKind === 'reskin-exploded') {
      roles = [
        hasDesign ? 'reskin-design-sheet' : 'reskin-target-character',
        ...(record.hasWeaponReference ? ['reskin-target-weapon' as const] : []),
      ];
      userPrompt = [record.userPrompt.trim(), request.note.trim() ? `修改要求：${request.note.trim()}` : ''].filter(Boolean).join('\n');
    } else if (outputKind === 'reskin-appendages') {
      roles = [
        'reskin-parts-sheet',
        'reskin-pose-image',
        hasDesign ? 'reskin-design-sheet' : 'reskin-target-character',
        ...(record.hasWeaponReference ? ['reskin-target-weapon' as const] : []),
      ];
    } else if (outputKind === 'reskin-paperdoll') {
      const usePdAnchor = shouldAttachOriginalStyleAnchorForSheet({
        styleLockActive: styleActive,
        hasAiDesignOrPose,
        existingExtraRole: null,
      });
      roles = [
        'reskin-parts-sheet',
        'reskin-pose-image',
        hasDesign ? 'reskin-design-sheet' : 'reskin-target-character',
        ...(usePdAnchor ? ['reskin-style-anchor' as const] : []),
      ];
    } else {
      const waveSheets = record.requests
        .map((r, i) => ({ r, i }))
        .filter(({ r }) => r.kind === request.kind && r.group === request.group);
      const pos = waveSheets.findIndex((entry) => entry.i === requestIndex);
      const baseExtra = pos > 0 || request.kind === 'repaint' ? 'reskin-style-anchor' : null;
      const extraRole = shouldAttachOriginalStyleAnchorForSheet({
        styleLockActive: styleActive,
        hasAiDesignOrPose,
        existingExtraRole: baseExtra,
      })
        ? 'reskin-style-anchor'
        : baseExtra;
      roles = sheetRolesForContext({
        hasPose,
        hasDesign,
        extraRole,
      });
      const base = request.kind === 'repaint' ? repaintPrompt(record.userPrompt, request.note) : record.userPrompt.trim();
      const slotNote = outputKind === 'reskin-sheet-free' ? freeSheetSlotNote(request.plan) : '';
      userPrompt = [base, slotNote].filter(Boolean).join('\n');
    }
    return compileReskinPreviewPrompt({
      outputKind,
      roles,
      userPrompt,
      width: request.plan.width,
      height: request.plan.height,
      backgroundColor: request.plan.backgroundColor,
      stylePresetId: record.stylePresetId,
      stylePrompt: record.stylePrompt,
    });
  } catch {
    return null;
  }
}

/** Converts a single stored `ReskinRequest` with a `finalPrompt` (or fake-mode request) into a `ReskinPromptPreviewItem`. */
export function buildStoredRequestPromptItem(
  record: ReskinRunRecord,
  requestIndex: number,
  ordinal = 1,
): ReskinPromptPreviewItem | null {
  const request = record.requests[requestIndex];
  if (!request || request.uploaded || request.hidden) return null;
  const outputKind = outputKindOfStoredRequest(record, request);
  let resolvedPrompt = request.finalPrompt;
  let resolvedImages: ReskinPromptImageRoleItem[] | null = null;
  if (!resolvedPrompt && record.fake && (request.status === 'received' || request.status === 'sent')) {
    const synth = synthesizePromptForFakeRequest(record, request, requestIndex, outputKind);
    if (synth) {
      resolvedPrompt = synth.finalPrompt;
      resolvedImages = synth.images;
    }
  }
  if (!resolvedPrompt) return null;
  const { tabLabel, title } = describeStoredRequest(record, request, requestIndex, ordinal);
  const status: ReskinPromptPreviewItem['status'] =
    request.status === 'sent' ? 'sending'
      : request.status === 'failed' ? 'failed'
        : request.status === 'cancelled' ? 'cancelled'
          : 'sent';
  const userInstruction = (() => {
    if (request.kind === 'design') return buildEarlyUserPrompt('design', record.userPrompt, request.note, '');
    if (request.kind === 'pose') {
      const dNote = request.design != null ? (record.requests[request.design]?.note ?? '') : '';
      return buildEarlyUserPrompt('pose', record.userPrompt, request.note, dNote);
    }
    if (request.kind === 'repaint') {
      const base = repaintPrompt(record.userPrompt, request.note);
      const slotNote = request.partMode === 'free' ? freeSheetSlotNote(request.plan) : '';
      return [base, slotNote].filter(Boolean).join('\n');
    }
    if (request.kind === 'exploded') {
      return [record.userPrompt.trim(), request.note.trim() ? `修改要求：${request.note.trim()}` : ''].filter(Boolean).join('\n');
    }
    if (request.kind === 'sheet' && request.partMode === 'free' && !request.dualDomainKind) {
      return [record.userPrompt.trim(), freeSheetSlotNote(request.plan)].filter(Boolean).join('\n');
    }
    return record.userPrompt.trim();
  })();
  return {
    id: `sent-req-${requestIndex}`,
    tabLabel,
    title,
    outputKind,
    outputKindLabel: RESKIN_OUTPUT_KIND_LABELS[outputKind],
    size: `${request.plan.width}×${request.plan.height}`,
    backgroundColor: request.plan.backgroundColor,
    images: resolvedImages ?? parseImagesFromFinalPrompt(resolvedPrompt, outputKind),
    userInstruction,
    finalPrompt: resolvedPrompt,
    regions: producedRegionsOf(request),
    status,
    modelLabel: request.modelName ?? request.remoteModelId ?? record.remoteModelId ?? (record.fake ? '离线模拟' : null),
  };
}

/** Lists every request in `record` that actually compiled/sent a `finalPrompt` (in-flight, completed, or offline fake). */
export function buildRunSentPromptItems(record: ReskinRunRecord | null | undefined): ReskinPromptPreviewItem[] {
  if (!record?.requests?.length) return [];
  const items: ReskinPromptPreviewItem[] = [];
  let ordinal = 0;
  for (let i = 0; i < record.requests.length; i += 1) {
    const req = record.requests[i];
    if (req.uploaded || req.hidden) continue;
    if (!req.finalPrompt && !(record.fake && (req.status === 'received' || req.status === 'sent'))) continue;
    ordinal += 1;
    const built = buildStoredRequestPromptItem(record, i, ordinal);
    if (built) items.push(built);
  }
  return items;
}
