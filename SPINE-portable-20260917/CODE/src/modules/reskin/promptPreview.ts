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
  ReskinCompanionPolicy,
  ReskinPartMode,
  ReskinRequest,
  ReskinRunRecord,
  ReskinSharedLrPolicy,
  ReskinWeaponPolicy,
  SheetPlan,
} from './core/contracts.ts';
import type { PreExecutionPlan } from './core/executionPlan.ts';
import { planDesignRequest } from './core/designSheet.ts';
import {
  EXPLODED_SIZE,
  freeSheetMaxCount,
  freeSheetSlotNote,
  viewSheetPromptNote,
} from './core/freePart.ts';
import { viewLabelChinese } from './core/viewGroups.ts';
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
  FREE_MAX_SLOTS_PER_SHEET,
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
import { buildSlotLabels, chineseSlotLabelOf, LABEL_BAND_PX } from './core/slotLabels.ts';
import type {
  CompanionAsset,
  TemplateDnaUserOverrides,
  TemplateDnaV23,
} from './core/templateDna.ts';
import {
  canReshapeWeaponInMode,
  compileReskinPrePlan,
  estimateFirstGenerationSheets,
  firstGenerationSkippedWeapons,
  reshapedWeaponOf,
  resolveTemplateDnaForPlan,
} from './requestPlan.ts';

export type ReskinReferenceRole =
  | 'reskin-target-character'
  | 'reskin-target-weapon'
  | 'reskin-target-companion'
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
  'reskin-target-companion': 'uploaded',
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
  'reskin-target-companion': '坐骑/魂体参考图',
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
  /** Optional v2.3 multi-entity track role (`'protagonist-pose'`, `'companion-pose'`, `'companion-sheet'`, `'phantom-completion'`, `'multi-weapon'`) for per-slot VLM review image routing. */
  trackRole?: ReskinRequest['trackRole'];
  /** Optional companion / phantom entity `assetId` when this item targets a non-protagonist track. */
  trackEntityId?: string;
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

/** Collects deduplicated non-empty pose redraw notes previously submitted for the active design sheet (scoped to a specific pose track when `trackEntityId` is supplied). */
export function collectPriorPoseNotes(
  record: Pick<ReskinRunRecord, 'requests' | 'design'>,
  upToIndex = record.requests.length,
  trackEntityId?: string | null,
): string[] {
  const seen = new Set<string>();
  const notes: string[] = [];
  const activeDesign = record.design ?? null;
  const targetCompanionId = trackEntityId && trackEntityId !== 'protagonist' ? trackEntityId : null;
  for (let i = 0; i < Math.min(upToIndex, record.requests.length); i += 1) {
    const req = record.requests[i];
    if (!req || req.kind !== 'pose' || req.uploaded || req.hidden) continue;
    if ((req.design ?? null) !== activeDesign) continue;
    if (targetCompanionId) {
      if (req.trackEntityId !== targetCompanionId) continue;
    } else if (req.trackRole === 'companion-pose') {
      continue;
    }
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

export const COMPANION_POSE_MARKER = '【副主体独立姿态轨：';
export const PHANTOM_AVATAR_POSE_SUBMARKER = '半身巨型守护法相/魔神魂体';

/**
 * Shared Chinese prompt directive for companion / phantom pose generation (`trackRole === 'companion-pose'`),
 * imported directly by `runner/generation.ts` to guarantee 100% zero preview-to-send drift.
 */
export function buildCompanionPosePromptExtra(
  comp: { kind: string; label: string },
  hasCompanionReference = false,
): string {
  const cleanLabel = comp.label.trim() || (comp.kind === 'phantom_avatar' ? '背后守护法相/魂体' : '坐骑/伴生副主体');
  if (comp.kind === 'phantom_avatar') {
    if (hasCompanionReference) {
      return [
        `【副主体独立姿态轨：${cleanLabel}（${PHANTOM_AVATAR_POSE_SUBMARKER} · 独立参考图）】`,
        '图1为已隐藏前方小体型本体角色、无遮挡的半身巨型守护法相/魔神魂体姿态底图（无下半身双腿与足部，腰部以下化为灵体气焰/披风拖尾，头部已抹除旧五官替换为无五官雕塑假人头几何体，严禁照搬旧模板面孔或紫色）；请严格按照用户上传的魂体/法相参考图自身的造型、面容神态、发冠/角饰、甲胄纹饰、灵体气焰材质与主副配色体系（不照搬人类主角外观），重绘一尊半身巨型守护法相/魔神魂体。',
        '严格锁定图1的双臂张开姿态、头肩胸廓体量、手掌动作、腰部以下灵体气焰/披风拖尾走势与画面落位；画面中严禁画出前方小体型人类本体角色或下半身双腿，严禁把假人头几何体或十字线画进成图，严禁照搬或残留图1旧模板原有的面孔、耳饰或紫色配色，保持均匀纯色背景。',
      ].join('');
    }
    return [
      `【副主体独立姿态轨：${cleanLabel}（${PHANTOM_AVATAR_POSE_SUBMARKER}）】`,
      '图1为已隐藏前方小体型本体角色、无遮挡的半身巨型守护法相/魔神魂体姿态底图（无下半身双腿与足部，腰部以下化为灵体气焰/披风拖尾，头部已抹除旧五官替换为无五官雕塑假人头几何体，严禁照搬旧模板面孔或紫色）；请参照新角色三视图设定图的发冠/发型主题元素、盔甲纹样风格与主副配色体系，重绘一尊与之配套的全新半身巨型守护法相/魔神魂体。',
      '严格锁定图1的双臂张开姿态、头肩胸廓体量、手掌动作、腰部以下灵体气焰/披风拖尾走势与画面落位；画面中严禁画出前方小体型人类本体角色或下半身双腿，严禁把假人头几何体或十字线画进成图，严禁照搬或残留图1旧模板原有的面孔、耳饰或紫色配色，保持均匀纯色背景。',
    ].join('');
  }
  const kindDesc =
    comp.kind === 'mount' ? '坐骑/骑兽'
      : comp.kind === 'pet_bird' ? '伴生飞禽/灵鸟'
        : comp.kind === 'floating_construct' ? '悬浮机关/伴生造物'
          : '独立伴生生物';
  if (hasCompanionReference) {
    return [
      `【副主体独立姿态轨：${cleanLabel}（${kindDesc} · 独立参考图）】`,
      `图1为已隐藏骑乘人物与其他遮挡、无遮挡的独立${kindDesc}姿态底图；请严格按照用户上传的${kindDesc}参考图自身的物种外形、头部吻部神态、鬃毛/冠羽/角饰、毛羽或鳞甲材质、鞍具甲具纹饰与主副配色体系（不照搬人类角色外观），重绘一只与之高度一致的`,
      `${kindDesc}，严格锁定图1的动作姿态、左右朝向、四肢/羽翼关节角度、鞍具/挽具连接位置与画面落位。`,
      '画面中仅绘制该独立坐骑/伴生生物本体，严禁在背上或周围画出骑手/人类角色，严禁残留旧模板原生物配色，保持均匀纯色背景。',
    ].join('');
  }
  return [
    `【副主体独立姿态轨：${cleanLabel}（${kindDesc}）】`,
    '图1为已隐藏骑乘人物与其他遮挡、无遮挡的独立坐骑/伴生生物姿态底图；请参照新角色三视图设定图的阵营画风、甲胄纹饰与主副配色体系，重绘一只与之配套的全新',
    `${kindDesc}，严格锁定图1的动作姿态、左右朝向、四肢/羽翼关节角度、鞍具/挽具连接位置与画面落位。`,
    '画面中仅绘制该独立坐骑/伴生生物本体，严禁在背上或周围画出骑手/人类角色，严禁残留旧模板原生物配色，保持均匀纯色背景。',
  ].join('');
}

/**
 * Rewrites a compiled `reskin-pose` prompt for `companion-pose` tracks (`phantom_avatar`, `mount`, `pet_bird`, `floating_construct`)
 * so zero humanoid foot/shoe/chibi-body instructions (`双脚落位`, `双脚鞋尖全部严格对齐`, `鞋靴以及服装`) leak into half-body legless
 * guardian phantoms or non-humanoid companion entities. Idempotent and shared 1:1 between UI preview and `runner/generation.ts`.
 */
export function rewritePosePromptForCompanion(
  finalPrompt: string,
  comp: { kind: string; label: string },
  hasCompanionReference?: boolean,
): string {
  const companionRefImg =
    /^(图\d+)：用户上传的坐骑\/魂体\/副主体参考图/mu.exec(finalPrompt)?.[1]
    ?? /坐骑\/魂体参考图（(图\d+)）/u.exec(finalPrompt)?.[1]
    ?? null;
  const usesCompanionRef = Boolean(hasCompanionReference || companionRefImg);
  const designImg =
    companionRefImg
    ?? /^(图\d+)：已确认的(?:目标|新)角色三视图设定图/mu.exec(finalPrompt)?.[1]
    ?? /三视图设定图（(图\d+)）/u.exec(finalPrompt)?.[1]
    ?? /设定图（(图\d+)）/u.exec(finalPrompt)?.[1]
    ?? '图2';

  if (comp.kind === 'phantom_avatar') {
    if (usesCompanionRef) {
      return finalPrompt
        .replace(
          /去掉武器且已转为无彩色灰阶素描的模板姿态底图（[^）]*）：[^。\n]+/u,
          `已隐藏前方小体型本体角色并转为无彩色灰阶素描的法相姿态底图（半身巨型守护法相/魔神魂体（无下半身双腿与足部，腰部以下化为灵体气焰/披风拖尾），头部已抹除旧五官替换为无五官雕塑假人头几何体，严禁照搬旧模板面孔或紫色）：严格复制其半身张臂动作、头肩胸廓体量、双臂手腕与手掌手势、躯干3/4朝向、头部偏转方向、腰部以下灵体气焰/披风拖尾落位及画面大小；严禁把假人头几何体、十字线、灰阶底色或旧模板面孔/耳饰/紫色花纹画进成图，头冠面容、甲胄纹饰、灵体材质与配色必须100%按${designImg}坐骑/魂体参考图重绘为唯一完整半身巨型守护法相/魔神魂体`,
        )
        .replace(
          /全身头身比例与四肢长度严格服从图1骨架或槽位落位（不擅自拉高躯干或强行改变原模板头身比，避免双层肩膀、叠人或错位）/gu,
          '半身巨型法相头肩胸廓体量、双臂跨度与腰部以下灵体气焰比例严格服从图1底图落位（无下半身双腿，避免双层肩膀、叠人或错位）',
        )
        .replace(
          /面部脸型长短与下颌圆润或折角比例严格忠实于目标角色参考图自身五官特征（禁止脱离原图擅自拉长下巴或套用千篇一律的大众模板脸）/gu,
          '法相面容神态与冠冕轮廓严格忠实于坐骑/魂体参考图自身造型（头部已抹除旧五官替换为无五官雕塑假人头几何体，严禁照搬旧模板面孔或紫色）',
        )
        .replace(
          /以待局部修改的当前同姿势基线图（(图\d+)）为底本进行受控局部修补：[^\n]+/u,
          (_match, baseImg: string) => {
            const partMatch = /补充参考图（(图\d+)）/u.exec(finalPrompt);
            const partClause = partMatch ? `参照用户补充参考图（${partMatch[1]}）完成所要求的外观调整，同时严格保持图1的法相姿态与${designImg}的其余造型设定。` : '';
            return `以待局部修改的当前同姿势基线图（${baseImg}）为底本进行受控局部修补：仅针对【补充说明与槽位约束】中指出的问题部位，参照坐骑/魂体参考图（${designImg}）进行精准修正，并对齐图1半身巨型守护法相/魔神魂体的完全相同张臂姿势、头肩胸廓体量、双臂手掌位置、头部与躯干朝向以及腰部以下灵体气焰/披风拖尾落位（严禁把假人头几何体、十字线或石膏灰块画出）。除本次明确要求修改的部位外，${baseImg}中其余已画对的法相头冠面容、甲胄纹饰、灵体气焰、配色与手型均须原样保留，严禁推倒重画或引起未修改部位变形。${partClause}双手保持空手（不画任何武器），严禁画出前方小体型人类角色或下半身双腿，严禁照搬旧模板面孔或紫色，不添加文字、标签或杂乱背景特效。`;
          },
        )
        .replace(
          /将坐骑\/魂体参考图（(图\d+)）中的目标坐骑\/魂体\/副主体，严格按照(图\d+)底图的完全相同姿势[^\n]+/u,
          (_match, cImg: string, guideImg: string) => {
            const partMatch = /补充参考图（(图\d+)）/u.exec(finalPrompt);
            const partClause = partMatch ? `参照用户补充参考图（${partMatch[1]}）完成所要求的外观调整，同时严格保持${guideImg}的法相姿态与${cImg}的其余造型设定。` : '';
            return `将坐骑/魂体参考图（${cImg}）中的目标守护法相/魔神魂体，严格按照${guideImg}底图的完全相同姿势与位置绘制为一尊半身巨型守护法相/魔神魂体纯色背景图：保持相同的半身张臂动作、头肩胸廓体量、双臂与手掌摆放、头部倾斜角度与朝向（头部视线、躯干胸骨中线及双臂展开方向全部严格对齐${guideImg}无五官雕塑假人头几何体的鼻楔十字线朝向，严禁把假人头球体、十字线或石膏灰色画进成图）、腰部以下化为灵体气焰/披风拖尾的走势，以及在画面中相同的大小与落位。100% 忠实还原${cImg}自身的头冠角饰、面容神态、甲胄纹样、灵体气焰材质与主副配色体系；该主体为半身巨型守护法相/魔神魂体（无下半身双腿与足部，腰部以下自然化为连贯的灵体气焰与披风条带拖尾），严禁补画下半身双腿。每只可见的法相手掌均严格放在${guideImg}对应的手腕与手掌位置上且保持空手（不画任何武器或手持物）。${partClause}绝不照搬或残留${guideImg}旧模板原有的面孔、耳饰、旧盔甲或紫色灵体配色，画面中只绘制唯一一尊完整威严的半身巨型守护法相/魔神魂体（严禁在前方画出小体型本体角色，严禁双层肩膀或多余手臂），不添加文字或标签。`;
          },
        )
        .replace(/、?双脚落位/gu, '、腰部以下灵体气焰/披风拖尾落位')
        .replace(/[及与]双脚鞋尖全部(?:必须)?严格对齐/gu, '及下部灵体气焰走势全部严格对齐')
        .replace(/、?双脚鞋尖/gu, '、下部灵体气焰走势')
        .replace(/、?鞋靴(?:以及|及)(?:全身)?服装(?:的真实宽窄长短)?/gu, '、甲胄服饰及腰部以下灵体气焰/披风拖尾')
        .replace(/鞋靴/gu, '下部灵体拖尾');
    }
    return finalPrompt
      .replace(
        /去掉武器且已转为无彩色灰阶素描的模板姿态底图（[^）]*）：[^。\n]+/u,
        `已隐藏前方小体型本体角色并转为无彩色灰阶素描的法相姿态底图（半身巨型守护法相/魔神魂体（无下半身双腿与足部，腰部以下化为灵体气焰/披风拖尾），头部已抹除旧五官替换为无五官雕塑假人头几何体，严禁照搬旧模板面孔或紫色）：严格复制其半身张臂动作、头肩胸廓体量、双臂手腕与手掌手势、躯干3/4朝向、头部偏转方向、腰部以下灵体气焰/披风拖尾落位及画面大小；严禁把假人头几何体、十字线、灰阶底色或旧模板面孔/耳饰/紫色花纹画进成图，头冠面容、甲胄纹饰、灵体材质与配色必须100%参照${designImg}新角色主题重绘为唯一完整半身巨型守护法相/魔神魂体`,
      )
      .replace(
        /已确认的目标角色三视图设定图：绘制该角色本人，[^。\n]+/u,
        '已确认的新角色三视图设定图：提取其冠冕发饰母题、甲胄纹样风格、阵营威严气质与主副配色体系，用于重绘与之同源配套的半身巨型守护法相/魔神魂体（无下半身双腿与足部，腰部以下化为灵体气焰/披风拖尾，严禁画成前方小体型人类角色本人；若设定图旁有独立武器栏，忽略旁边单独武器）',
      )
      .replace(/站姿动作、头部偏转朝向/gu, '半身张臂姿态、头部偏转朝向、下部灵体气焰')
      .replace(/站姿动作、关节位置/gu, '半身张臂姿态、双臂关节位置')
      .replace(/不提供任何五官长相或旧服饰(?:花纹)?/gu, '不提供任何旧模板五官面孔、耳饰或旧紫色纹饰')
      .replace(/对角色身份、表情与全身外观具有最高权威/gu, '对新守护法相的主题配色、冠冕甲胄母题与画风质感具有最高权威')
      .replace(
        /全身头身比例与四肢长度严格服从图1骨架或槽位落位（不擅自拉高躯干或强行改变原模板头身比，避免双层肩膀、叠人或错位）/gu,
        '半身巨型法相头肩胸廓体量、双臂跨度与腰部以下灵体气焰比例严格服从图1底图落位（无下半身双腿，避免双层肩膀、叠人或错位）',
      )
      .replace(
        /面部脸型长短与下颌圆润或折角比例严格忠实于目标角色参考图自身五官特征（禁止脱离原图擅自拉长下巴或套用千篇一律的大众模板脸）/gu,
        '法相面容神态与冠冕轮廓契合新角色阵营主题（头部已抹除旧五官替换为无五官雕塑假人头几何体，严禁照搬旧模板面孔或紫色）',
      )
      .replace(
        /以待局部修改的当前同姿势基线图（(图\d+)）为底本进行受控局部修补：[^\n]+/u,
        (_match, baseImg: string) => {
          const partMatch = /补充参考图（(图\d+)）/u.exec(finalPrompt);
          const partClause = partMatch ? `参照用户补充参考图（${partMatch[1]}）完成所要求的外观调整，同时严格保持图1的法相姿态与${designImg}的主题风格。` : '';
          return `以待局部修改的当前同姿势基线图（${baseImg}）为底本进行受控局部修补：仅针对【补充说明与槽位约束】中指出的问题部位，参照设定图（${designImg}）主题设定进行精准修正，并对齐图1半身巨型守护法相/魔神魂体的完全相同张臂姿势、头肩胸廓体量、双臂手掌位置、头部与躯干朝向以及腰部以下灵体气焰/披风拖尾落位（严禁把假人头几何体、十字线或石膏灰块画出）。除本次明确要求修改的部位外，${baseImg}中其余已画对的法相头冠面容、甲胄纹饰、灵体气焰、配色与手型均须原样保留，严禁推倒重画或引起未修改部位变形。${partClause}双手保持空手（不画任何武器），严禁画出前方小体型人类角色或下半身双腿，严禁照搬旧模板面孔或紫色，不添加文字、标签或杂乱背景特效。`;
        },
      )
      .replace(
        /将设定图（(图\d+)）中的目标角色，严格按照(图\d+)中底图的完全相同姿势与位置绘制为一张全身纯色背景图：[^\n]+/u,
        (_match, dImg: string, guideImg: string) => {
          const partMatch = /补充参考图（(图\d+)）/u.exec(finalPrompt);
          const partClause = partMatch ? `参照用户补充参考图（${partMatch[1]}）完成所要求的外观调整，同时严格保持${guideImg}的法相姿态与${dImg}的主题风格。` : '';
          return `参照设定图（${dImg}）中目标角色的冠冕发饰母题、甲胄纹样风格与主副配色体系，严格按照${guideImg}底图的完全相同姿势与位置绘制一尊半身巨型守护法相/魔神魂体纯色背景图：保持相同的半身张臂动作、头肩胸廓体量、双臂与手掌摆放、头部倾斜角度与朝向（头部视线、躯干胸骨中线及双臂展开方向全部严格对齐${guideImg}无五官雕塑假人头几何体的鼻楔十字线朝向，严禁把假人头球体、十字线或石膏灰色画进成图）、腰部以下化为灵体气焰/披风拖尾的走势，以及在画面中相同的大小与落位。该主体为半身巨型守护法相/魔神魂体（无下半身双腿与足部，腰部以下自然化为连贯的灵体气焰与披风条带拖尾），严禁画成全身站立的小体型人类角色或补画下半身双腿。每只可见的法相手掌均严格放在${guideImg}对应的手腕与手掌位置上且保持空手（不画任何武器或手持物）。${partClause}绝不照搬或残留${guideImg}旧模板原有的面孔、耳饰、旧盔甲或紫色灵体配色，画面中只绘制唯一一尊完整威严的半身巨型守护法相/魔神魂体（严禁在前方画出小体型本体角色，严禁双层肩膀或多余手臂），不添加文字或标签。`;
        },
      )
      .replace(
        /角色头部、面部视线、躯干透视与双脚鞋尖全部必须明确朝向画面左侧（严格对齐图1鼻楔、胸骨中线与朝左脚尖）/gu,
        '守护法相头部、视线、躯干透视与双臂姿态全部必须明确朝向画面左侧（严格对齐图1假人头鼻楔与胸骨中线）',
      )
      .replace(/、?双脚落位/gu, '、腰部以下灵体气焰/披风拖尾落位')
      .replace(/[及与]双脚鞋尖全部(?:必须)?严格对齐/gu, '及下部灵体气焰走势全部严格对齐')
      .replace(/、?双脚鞋尖/gu, '、下部灵体气焰走势')
      .replace(/、?鞋靴(?:以及|及)(?:全身)?服装(?:的真实宽窄长短)?/gu, '、甲胄服饰及腰部以下灵体气焰/披风拖尾')
      .replace(/鞋靴/gu, '下部灵体拖尾');
  }

  const kindDesc =
    comp.kind === 'mount' ? '坐骑/骑兽'
      : comp.kind === 'pet_bird' ? '伴生飞禽/灵鸟'
        : comp.kind === 'floating_construct' ? '悬浮机关/伴生造物'
          : '独立伴生生物';
  if (usesCompanionRef) {
    return rewritePosePromptForPureCreature(finalPrompt)
      .replace(
        /已转为无彩色灰阶素描的异兽\/动物模板姿态底图（[^）]*）：[^。\n]+/u,
        `已隐藏骑乘人物并转为无彩色灰阶素描的独立${kindDesc}姿态底图（完整保留原模板生物的头部吻部、躯干体量、四肢蹄爪或羽翼、尾巴及鞍具/挽具的灰阶结构与朝向）：严格复制其站姿动作、身体比例体量、四肢/羽翼关节角度、躯干与头部左右朝向、蹄爪落位及画面大小；严禁残留无彩色灰阶底色或照搬旧模板原有生物配色与旧纹饰，全身毛羽/鳞甲、头部神态、鞍具配饰与配色必须100%按${designImg}坐骑/魂体参考图重绘为唯一完整${kindDesc}`,
      )
      .replace(/、?双脚落位/gu, '、四肢/支撑落位')
      .replace(/、?双脚鞋尖/gu, '、四肢/支撑朝向')
      .replace(/鞋靴/gu, '甲具配饰');
  }
  return rewritePosePromptForPureCreature(finalPrompt)
    .replace(
      /已确认的目标角色三视图设定图：绘制该异兽\/动物主体本身，[^。\n]+/u,
      `已确认的新角色三视图设定图：提取其阵营画风、甲胄纹饰与主副配色体系，用于重绘与之配套的独立${kindDesc}（画面仅绘制该${kindDesc}本体，严禁添加骑手或人类角色）`,
    )
    .replace(
      /将设定图（(图\d+)）中的目标异兽\/动物主体，严格按照(图\d+)模板姿态底图的完全相同姿势与位置绘制为一张全身纯色背景图：/u,
      `参照设定图（$1）的阵营画风、甲胄纹样与主副配色体系，严格按照$2无遮挡姿态底图的完全相同姿势与位置重绘一只配套的${kindDesc}纯色背景图：`,
    )
    .replace(/、?双脚落位/gu, '、四肢/支撑落位')
    .replace(/、?双脚鞋尖/gu, '、四肢/支撑朝向')
    .replace(/鞋靴/gu, '甲具配饰');
}

/**
 * Shared Chinese prompt directive for companion parts sheets (`trackRole === 'companion-sheet'`) and
 * phantom completion parts sheets (`trackRole === 'phantom-completion'`), shared 1:1 between UI preview and runner send.
 */
export function buildCompanionSheetPromptExtra(
  comp: { kind: string; label: string },
  isPhantomCompletion: boolean,
  hasCompanionReference = false,
): string {
  const cleanLabel = comp.label.trim() || (isPhantomCompletion || comp.kind === 'phantom_avatar' ? '守护法相/魂体' : '坐骑/伴生副主体');
  if (isPhantomCompletion || comp.kind === 'phantom_avatar') {
    const refPhrase = hasCompanionReference ? '结合坐骑/魂体参考图补全被遮挡端头与细节' : '结合设定图补全被遮挡端头';
    return `【守护法相独立补全部件版：${cleanLabel}】图1画布上的所有部件槽位均属于背后巨型守护法相/神魔灵体的躯干、披风条带、发束或肢体拆件，绝非前方小体型人类本体角色！请严格对齐参考图中守护法相的配色、灵体材质、甲胄花纹与光影绘制每个完整闭合的独立条带/部件，${refPhrase}，严禁画成人类小角色的衣服或肢体，严禁残留旧模板紫色法相纹理。`;
  }
  const refPhrase = hasCompanionReference ? '严格按照坐骑/魂体参考图与副主体同姿势图的外观配色、毛羽/甲具材质与朝向' : '严格按照图2副主体的外观配色、毛羽/甲具材质与朝向';
  return `【副主体独立拆件部件版：${cleanLabel}】图1画布上的所有部件槽位均属于坐骑/伴生生物（${cleanLabel}）的身体、四肢、羽翼、尾羽或鞍具拆件，绝非骑乘的人类小角色/主角本体！请${refPhrase}，在每个槽位内绘制完整闭合的独立生物/坐骑部件并补全关节重叠圆弧端头，严禁混入人类主角的头部、衣服或四肢。`;
}

/**
 * Shared Chinese prompt directive for dedicated rigid multi-weapon / `auto_theme` weapon canvases
 * (`trackRole === 'multi-weapon'` or `weaponPolicy === 'auto_theme'`), shared 1:1 between UI preview and runner send.
 */
export function buildMultiWeaponPromptExtra(
  unit: { regionName: string; label: string },
  autoTheme: boolean,
): string {
  const displayLabel = unit.label && unit.label.trim() && unit.label.trim() !== unit.regionName
    ? `${unit.label.trim()}（${unit.regionName}）`
    : unit.regionName;
  const isShield = /(?:^|[_-])dun\d*$|shield|盾/iu.test(`${unit.regionName} ${unit.label}`);
  const kindHint = isShield ? '副手盾牌/护盾器物' : '独立手持兵刃/器物';
  if (autoTheme) {
    return `【按新角色主题自动配武：${displayLabel} · ${kindHint}】本次按新角色主题自动设计配套武器：请依据目标角色三视图设定图（或角色参考图）的阵营流派、服装甲胄造型、纹饰元素与主副配色体系，为角色量身设计并绘制一件风格高度统一的全新${kindHint}。将握持中心准确对准图1画布上的浅色引导圆环，主轴顺着浅色引导直线方向延展；仅绘制这一件完整不裁切的独立器物，严禁照搬旧模板原武器造型，严禁画手部、人物或浅色引导圆环直线。`;
  }
  return `【独立刚性武器换形轨：${displayLabel} · ${kindHint}】请严格参照武器参考图（或设定图武器造型）在图1定位画布上独立绘制该件${kindHint}（${displayLabel}），将握持锚点对准浅色引导圆环并顺着浅色引导直线方向摆放；仅绘制这一件完整不裁切的独立器物，严禁画手部、人物或浅色引导圆环直线。`;
}

export const PURE_CREATURE_POSE_MARKER = '【纯异兽/四足动物主体姿态轨】';
export const PURE_CREATURE_POSE_EXTRA = '【独立非人形生物姿态轨】本模板为纯生物/动物骨架（绝非人形角色，完整保留生物头颈与躯干自然灰阶结构）：请严格对齐图1生物的头颈、躯干、四肢/双翼与尾部姿态、左右朝向及画面落位，按图2设定重绘唯一完整生物主体，严禁添加人类骑手或人形手脚。';

/** True when `template` / `dna` represents a standalone non-humanoid quadruped/creature rig (`一级马`, `212 肥鸡`, etc.). */
export function isPureCreatureTemplate(
  template?: StaticTemplate | null,
  dna?: TemplateDnaV23 | null,
): boolean {
  const resolved = dna ?? (template ? resolveTemplateDnaForPlan(template) : null);
  if (resolved?.primaryEntity.entityKind === 'pure_creature') return true;
  if (resolved?.primaryEntity.posture === 'pure_creature') return true;
  return template?.custom?.rigProfile?.archetype === 'quadruped_creature';
}

/**
 * Rewrites a compiled `reskin-pose` prompt for `pure_creature` templates so zero humanoid dummy-head,
 * arms/hands/fingers, or footwear instructions leak into horse/bird/creature pose generation, while
 * keeping all `【...】` sections, `图1..N` role indices, and chroma-key `#hex` background tail intact.
 */
export function rewritePosePromptForPureCreature(finalPrompt: string): string {
  return finalPrompt
    .replace(/，?未使用人形雕塑假人头或十字线引导/gu, '，完整保留生物头颈与躯干自然灰阶结构')
    .replace(
      /去掉武器且已转为无彩色灰阶素描的模板姿态底图（[^）]*）：[^。\n]+/u,
      '已转为无彩色灰阶素描的异兽/动物模板姿态底图（完整保留原模板生物的头部吻部、躯干体量、四肢蹄爪或羽翼、尾巴及配饰的灰阶结构与朝向）：严格复制其站姿动作、身体比例体量、四肢/羽翼关节角度、躯干与头部左右朝向、蹄爪落位及画面大小；严禁残留无彩色灰阶底色或照搬旧模板原有生物配色与旧纹饰，全身毛羽/鳞甲、头部神态、配饰与配色必须100%重绘为目标生物唯一完整主体',
    )
    .replace(
      /已确认的目标角色三视图设定图：绘制该角色本人，[^。\n]+/u,
      '已确认的目标角色三视图设定图：绘制该异兽/动物主体本身，完整保留其头部吻部特征、眼睛神态、鬃毛/冠羽/角饰、毛羽或鳞甲材质配色、四肢蹄爪、尾巴及鞍具配饰（画面仅绘制该独立生物主体，严禁添加骑手或人类角色）',
    )
    .replace(/不提供任何五官长相或旧服饰花纹/gu, '不提供任何旧生物配色或旧毛羽纹饰')
    .replace(/脸型五官、发型、服装与构图/gu, '头部特征、毛羽鳞甲、配饰与构图')
    .replace(/角色身份、表情与全身外观/gu, '生物种类身份、神态与全身毛羽甲具外观')
    .replace(
      /面部脸型长短与下颌圆润或折角比例严格忠实于目标角色参考图自身五官特征（禁止脱离原图擅自拉长下巴或套用千篇一律的大众模板脸）/gu,
      '头部吻部比例与躯干四肢形态严格忠实于目标生物设定特征',
    )
    .replace(/避免双层肩膀、叠人或错位/gu, '避免叠肢、重影或错位')
    .replace(
      /角色头部、面部视线、躯干透视与双脚鞋尖全部必须明确朝向画面左侧（严格对齐图1鼻楔、胸骨中线与朝左脚尖）/gu,
      '生物头部吻部、视线、躯干透视与四肢蹄爪全部必须明确朝向画面左侧（严格对齐图1头部吻部、躯干与四肢朝向）',
    )
    .replace(
      /以待局部修改的当前同姿势基线图（(图\d+)）为底本进行受控局部修补：[^\n]+/u,
      (_match, baseImg: string) => {
        const designMatch = /设定图（(图\d+)）/u.exec(finalPrompt);
        const designImg = designMatch?.[1] ?? '图3';
        const partMatch = /补充参考图（(图\d+)）/u.exec(finalPrompt);
        const partClause = partMatch ? `参照用户补充参考图（${partMatch[1]}）完成所要求的外观调整，同时严格保持图1的姿势与${designImg}的其余设定。` : '';
        return `以待局部修改的当前同姿势基线图（${baseImg}）为底本进行受控局部修补：仅针对【补充说明与槽位约束】中指出的问题部位，参照设定图（${designImg}）进行精准修正，并严格对齐图1异兽/动物模板底图的完全相同姿势、关节连接、头部吻部与躯干四肢的左右朝向（默认朝向画面右侧，严禁擅自左右翻转，严禁残留灰阶底色）以及画面相同的大小与落位。除本次明确要求修改的部位外，${baseImg}中其余已画对的头部特征、毛羽鳞甲、配色与配饰均须原样保留，严禁推倒重画或引起未修改部位变形。${partClause}画面仅绘制该独立生物主体，严禁添加人类骑手、手持武器、文字、标签或杂乱特效。`;
      },
    )
    .replace(
      /将设定图（(图\d+)）中的目标角色，严格按照(图\d+)中底图的完全相同姿势与位置绘制为一张全身纯色背景图：[^\n]+/u,
      (_match, designImg: string, guideImg: string) => {
        const partMatch = /补充参考图（(图\d+)）/u.exec(finalPrompt);
        const partClause = partMatch ? `参照用户补充参考图（${partMatch[1]}）完成所要求的外观调整，同时严格保持${guideImg}的姿势与${designImg}的其余设定。` : '';
        return `将设定图（${designImg}）中的目标异兽/动物主体，严格按照${guideImg}模板姿态底图的完全相同姿势与位置绘制为一张全身纯色背景图：保持相同的站立或展翅动作、躯干体量、四肢/羽翼关节摆放、头部与吻部倾斜角度、全身左右朝向（严格对齐${guideImg}生物头部吻部、躯干与四肢蹄爪的左右朝向，默认朝向画面右侧，严禁画成相反朝向，且严禁残留${guideImg}的无彩色灰阶底色）、取景视角，以及在画面中相同的大小与落位。完整保留设定图目标生物自身的头部吻部特征、眼睛神态、鬃毛/冠羽/角饰、毛羽或鳞甲材质配色、四肢蹄爪、尾巴以及鞍具/挽具配饰。${partClause}画面中只绘制唯一一只完整连贯的目标异兽/动物主体（严禁叠肢、多余肢体或旧模板生物残留），严禁在背上或周围添加人类角色、骑手或手持武器，不添加文字、标签或特效。`;
      },
    );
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
  isPureCreature?: boolean;
  companionPose?: { kind: string; label: string } | null;
}): { finalPrompt: string; images: ReskinPromptImageRoleItem[] } {
  const rawRefs: WorkflowReference[] = input.roles.map((role, idx) => ({
    imageId: `preview-${idx + 1}`,
    version: 'v1',
    sha256: `sha256-${String(idx + 1).padStart(64, '0')}`,
    roles: [role],
    sourceKind: ROLE_SOURCE_KIND[role],
    artifactRef: 'pending',
  }));
  const sortedRoles = fitsReskinShape(input.outputKind, rawRefs)
    ? [...input.roles]
    : [...input.roles].sort(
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
  const rawFinalPrompt = compileWorkflowPrompt({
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
  const inferredCompanion: { kind: string; label: string } | null = input.companionPose
    ?? (input.userPrompt.includes(COMPANION_POSE_MARKER)
      ? {
          kind: input.userPrompt.includes(PHANTOM_AVATAR_POSE_SUBMARKER) || /守护法相|魔神魂体/u.test(input.userPrompt)
            ? 'phantom_avatar'
            : /坐骑|骑兽/u.test(input.userPrompt)
              ? 'mount'
              : /飞禽|灵鸟/u.test(input.userPrompt)
                ? 'pet_bird'
                : /悬浮机关|伴生造物/u.test(input.userPrompt)
                  ? 'floating_construct'
                  : 'pure_creature',
          label: /【副主体独立姿态轨：([^（】]+)/u.exec(input.userPrompt)?.[1]?.trim() ?? '副主体',
        }
      : null);
  const finalPrompt = input.outputKind === 'reskin-pose'
    ? inferredCompanion
      ? rewritePosePromptForCompanion(rawFinalPrompt, inferredCompanion, sortedRoles.includes('reskin-target-companion'))
      : (
        input.isPureCreature
        || input.userPrompt.includes(PURE_CREATURE_POSE_MARKER)
        || input.userPrompt.includes('【独立非人形生物姿态轨】')
      )
        ? rewritePosePromptForPureCreature(rawFinalPrompt)
        : rawFinalPrompt
    : rawFinalPrompt;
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
  hasCompanionRef?: boolean;
  designLeadsPose?: boolean;
  extraRole?: 'reskin-part-reference' | 'reskin-style-anchor' | null;
}): ReskinReferenceRole[] {
  const roles: ReskinReferenceRole[] = ['reskin-parts-sheet'];
  if (options.hasPose && !options.poseEqualsCharacter) {
    const designRole: ReskinReferenceRole = options.hasCompanionRef ? 'reskin-target-companion' : 'reskin-design-sheet';
    if (options.designLeadsPose) {
      roles.push(designRole, 'reskin-pose-image');
    } else {
      roles.push('reskin-pose-image', designRole);
    }
  } else {
    roles.push(
      options.hasCompanionRef
        ? 'reskin-target-companion'
        : options.hasDesign
          ? 'reskin-design-sheet'
          : 'reskin-target-character',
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
  /** Companion `assetId`s for which the user uploaded an explicit mount/phantom reference image. */
  companionReferenceAssetIds?: readonly string[];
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
  /** Optional v2.3 unified execution plan / Template DNA inputs so pre-submission prompt preview shares `PreExecutionPlan` 1:1. */
  prePlan?: PreExecutionPlan | null;
  dna?: TemplateDnaV23 | null;
  skeletonBytes?: Uint8Array | null;
  dnaOverrides?: TemplateDnaUserOverrides | null;
  weaponPolicy?: ReskinWeaponPolicy;
  companionPolicies?: Readonly<Record<string, ReskinCompanionPolicy>>;
  sharedLRPolicy?: ReskinSharedLrPolicy;
  harmonizeEffects?: boolean;
  autoBudgetCap?: number | null;
}): {
  immediateSend: boolean;
  items: ReskinPromptPreviewItem[];
  prePlan?: PreExecutionPlan | null;
} {
  const cleanPrompt = input.userPrompt.trim();
  const hasOwnDesign = Boolean(input.hasOwnDesign);
  const hasOwnPose = Boolean(input.hasOwnPose);
  const styleActive = isReskinStyleLockActive(input.stylePresetId, input.stylePrompt);
  const firstBg = input.initialBackgroundColor && /^#[a-f0-9]{6}$/iu.test(input.initialBackgroundColor)
    ? input.initialBackgroundColor
    : DEFAULT_PREVIEW_BG;
  const firstBgApprox = !input.initialBackgroundColor;

  const resolvedDna = input.template
    ? resolveTemplateDnaForPlan(input.template, {
        dna: input.dna,
        skeletonBytes: input.skeletonBytes,
        overrides: input.dnaOverrides,
      })
    : null;
  const resolvedPrePlan: PreExecutionPlan | null = input.prePlan
    ?? (input.template && resolvedDna
      ? compileReskinPrePlan({
          template: input.template,
          partMode: input.partMode,
          withDesign: input.withDesign,
          hasOwnDesign,
          hasOwnPose,
          hasWeaponReference: input.hasWeaponReference,
          dna: resolvedDna,
          skeletonBytes: input.skeletonBytes,
          dnaOverrides: input.dnaOverrides,
          weaponPolicy: input.weaponPolicy,
          companionPolicies: input.companionPolicies,
          sharedLRPolicy: input.sharedLRPolicy,
          harmonizeEffects: input.harmonizeEffects,
          autoBudgetCap: input.autoBudgetCap,
          backgroundHex: firstBg,
        })
      : null);

  const effectiveWeaponPolicy: ReskinWeaponPolicy =
    resolvedPrePlan?.config.weaponPolicy
    ?? input.weaponPolicy
    ?? (input.hasWeaponReference ? 'custom_ref' : 'keep_original');
  const canWeapon = input.template
    ? canReshapeWeaponInMode(input.template, input.partMode, resolvedDna)
    : false;
  const hasTemplateWeapon = Boolean(
    input.template && (
      (resolvedDna && resolvedDna.weaponGroups.length > 0)
      || canWeapon
      || classifyParts(input.template).some((p) => p.lane === 'weapon')
    ),
  );
  const disallowWeaponRef = effectiveWeaponPolicy === 'keep_original' || effectiveWeaponPolicy === 'hide';
  const hasWeaponRef = Boolean(
    input.hasWeaponReference
    && !disallowWeaponRef
    && effectiveWeaponPolicy === 'custom_ref'
    && (canWeapon || ((input.weaponPolicy === 'custom_ref' || Boolean(input.template?.custom)) && hasTemplateWeapon)),
  );
  const pureCreature = isPureCreatureTemplate(input.template, resolvedDna);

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
      return { immediateSend: true, items, ...(resolvedPrePlan ? { prePlan: resolvedPrePlan } : {}) };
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
    const facingOverride = poseFacingOverridePrompt(
      input.template?.custom?.rigProfile?.facing ?? (input.template?.custom?.faces === 'left' ? 'left' : undefined),
    );
    const creatureExtra = !useMannequin && pureCreature ? PURE_CREATURE_POSE_EXTRA : '';
    const poseUserPrompt = [buildEarlyUserPrompt('pose', cleanPrompt, '', ''), facingOverride, creatureExtra].filter(Boolean).join('\n');
    const compiled = compileReskinPreviewPrompt({
      outputKind: poseKind,
      roles,
      userPrompt: poseUserPrompt,
      width: plan.width,
      height: plan.height,
      backgroundColor: plan.backgroundColor,
      stylePresetId: input.stylePresetId,
      stylePrompt: input.stylePrompt,
      isPureCreature: pureCreature,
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
      ...(resolvedPrePlan && resolvedPrePlan.companionTracks.length > 0 ? { trackRole: 'protagonist-pose' as const } : {}),
      status: 'upcoming',
    });

    const companionRefSet = new Set(input.companionReferenceAssetIds ?? []);
    if (resolvedPrePlan && !hasOwnPose) {
      for (const compTrack of resolvedPrePlan.companionTracks) {
        if (compTrack.poseRequests < 1) continue;
        const refSample = compTrack.referenceFrame.sampleTime;
        const compSpec = { kind: compTrack.kind, label: compTrack.label };
        const hasCompRef = companionRefSet.has(compTrack.assetId);
        const compExtra = buildCompanionPosePromptExtra(compSpec, hasCompRef);
        const compPosePrompt = [buildEarlyUserPrompt('pose', cleanPrompt, '', ''), compExtra].filter(Boolean).join('\n');
        const compRoles: ReskinReferenceRole[] = [
          'reskin-assembly-guide',
          hasCompRef ? 'reskin-target-companion' : 'reskin-design-sheet',
          ...(!hasCompRef && attachPoseStyleAnchor ? ['reskin-style-anchor' as const] : []),
        ];
        const compCompiled = compileReskinPreviewPrompt({
          outputKind: 'reskin-pose',
          roles: compRoles,
          userPrompt: compPosePrompt,
          width: plan.width,
          height: plan.height,
          backgroundColor: plan.backgroundColor,
          stylePresetId: input.stylePresetId,
          stylePrompt: input.stylePrompt,
          companionPose: compSpec,
        });
        items.push({
          id: `composer-companion-pose-${compTrack.assetId}`,
          slotKey: `pose:companion:${compTrack.assetId}`,
          tabLabel: `${compTrack.label}姿态`,
          title: `副主体同姿势图（${compTrack.label} · ${refSample.animation}${hasCompRef ? ' · 独立参考图' : ''}）`,
          outputKind: 'reskin-pose',
          outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-pose'],
          size: `${plan.width}×${plan.height}`,
          backgroundColor: plan.backgroundColor,
          backgroundApproximate: true,
          images: compCompiled.images,
          userInstruction: compPosePrompt,
          finalPrompt: rewritePosePromptForCompanion(compCompiled.finalPrompt, compSpec, hasCompRef),
          trackRole: 'companion-pose',
          trackEntityId: compTrack.assetId,
          status: 'upcoming',
        });
      }
    }

    if (!input.autoAdvance) {
      return { immediateSend: true, items, ...(resolvedPrePlan ? { prePlan: resolvedPrePlan } : {}) };
    }
  }

  // Sheets (+ companion sheets + optional phantom completion + weapon track requests).
  if (input.template) {
    const willHaveDesign = hasOwnDesign || startAtDesign;
    const willHavePose = hasOwnPose || startAtDesign || startAtPose;
    const willHaveAiDesignOrPose = startAtDesign || startAtPose;
    const sheetBg = !startAtDesign && !startAtPose ? firstBg : DEFAULT_PREVIEW_BG;
    const sheetBgApprox = !startAtDesign && !startAtPose ? firstBgApprox : true;
    const outputKind: ReskinOutputKind = input.partMode === 'free' ? 'reskin-sheet-free' : 'reskin-sheet';

    if (resolvedPrePlan) {
      const singleLegacyWeapon = input.template ? reshapedWeaponOf(input.template) : null;
      const dnaWeaponRegionSet = new Set(
        (resolvedDna?.weaponGroups ?? []).flatMap((g) => g.units.map((u) => u.regionName)),
      );
      const weaponRegionSet = new Set([
        ...classifyParts(input.template).filter((p) => p.lane === 'weapon').map((p) => p.regionName),
        ...dnaWeaponRegionSet,
      ]);
      const plannedDedicatedWeaponRegions = new Set<string>(
        resolvedPrePlan.weaponTracks.flatMap((t) => (
          t.dedicatedWeaponRequests > 0
            ? (t.dedicatedRigidUnits.length > 0
              ? t.dedicatedRigidUnits
              : (singleLegacyWeapon ? [singleLegacyWeapon] : []))
            : []
        )),
      );
      const companionRefSet = new Set(input.companionReferenceAssetIds ?? []);
      const directOnSheetWeaponRef = hasWeaponRef && !startAtDesign;
      const emitPlannedSheetPreview = (
        plan: SheetPlan,
        meta: {
          id: string;
          slotKey: string;
          tabLabel: string;
          titlePrefix: string;
          sameTrackIndex: number;
          isCompanionTrack?: boolean;
          hasCompanionRef?: boolean;
          trackRole?: ReskinRequest['trackRole'];
          trackEntityId?: string;
          status?: ReskinPromptPreviewItem['status'];
          trackNote?: string;
        },
      ) => {
        const slotNote = outputKind === 'reskin-sheet-free' ? freeSheetSlotNote(plan) : '';
        const promptText = [cleanPrompt, meta.trackNote ?? '', slotNote].filter(Boolean).join('\n');
        const hasWeaponSlotOnSheet = !meta.isCompanionTrack
          && directOnSheetWeaponRef
          && plan.slots.some((s) => weaponRegionSet.has(s.regionName) && !plannedDedicatedWeaponRegions.has(s.regionName));
        const baseExtraRole = hasWeaponSlotOnSheet
          ? 'reskin-part-reference'
          : (meta.sameTrackIndex > 0 ? 'reskin-style-anchor' : null);
        const extraRole = hasWeaponSlotOnSheet
          ? 'reskin-part-reference'
          : (!meta.hasCompanionRef && shouldAttachOriginalStyleAnchorForSheet({
              styleLockActive: styleActive,
              hasAiDesignOrPose: willHaveAiDesignOrPose,
              existingExtraRole: baseExtraRole,
            }))
            ? 'reskin-style-anchor'
            : baseExtraRole;
        const roles = sheetRolesForContext({
          hasPose: meta.isCompanionTrack ? (startAtDesign || startAtPose) : willHavePose,
          poseEqualsCharacter: Boolean(hasOwnPose && input.poseIsOnlyReference && !willHaveDesign && !meta.isCompanionTrack),
          hasDesign: willHaveDesign,
          hasCompanionRef: Boolean(meta.hasCompanionRef),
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
          id: meta.id,
          slotKey: meta.slotKey,
          tabLabel: meta.tabLabel,
          title: `${meta.titlePrefix}（${RESKIN_OUTPUT_KIND_LABELS[outputKind]} · ${regions.length} 个部件）`,
          outputKind,
          outputKindLabel: RESKIN_OUTPUT_KIND_LABELS[outputKind],
          size: `${plan.width}×${plan.height}`,
          backgroundColor: sheetBg,
          backgroundApproximate: sheetBgApprox,
          images: compiled.images,
          userInstruction: promptText,
          finalPrompt: compiled.finalPrompt,
          regions,
          ...(meta.trackRole ? { trackRole: meta.trackRole } : {}),
          ...(meta.trackEntityId ? { trackEntityId: meta.trackEntityId } : {}),
          status: meta.status ?? 'upcoming',
        });
      };

      resolvedPrePlan.protagonistSheets.forEach((plan, index) => {
        emitPlannedSheetPreview(plan, {
          id: `composer-sheet-${index + 1}`,
          slotKey: `sheet:${index}`,
          tabLabel: resolvedPrePlan.protagonistSheets.length > 1 ? `部件版 ${index + 1}` : '部件版',
          titlePrefix: `部件版 ${index + 1}`,
          sameTrackIndex: index,
          isCompanionTrack: false,
        });
      });

      for (const compTrack of resolvedPrePlan.companionTracks) {
        const hasCompRef = companionRefSet.has(compTrack.assetId);
        compTrack.baseSheets.forEach((plan, cIdx) => {
          emitPlannedSheetPreview(plan, {
            id: `composer-companion-sheet-${compTrack.assetId}-${cIdx + 1}`,
            slotKey: `companion-sheet:${compTrack.assetId}:${cIdx}`,
            tabLabel: compTrack.baseSheets.length > 1 ? `${compTrack.label}版 ${cIdx + 1}` : `${compTrack.label}版`,
            titlePrefix: `副主体部件版（${compTrack.label}${compTrack.baseSheets.length > 1 ? ` · ${cIdx + 1}` : ''}）`,
            sameTrackIndex: cIdx,
            isCompanionTrack: true,
            hasCompanionRef: hasCompRef,
            trackRole: 'companion-sheet',
            trackEntityId: compTrack.assetId,
            trackNote: buildCompanionSheetPromptExtra({ kind: compTrack.kind, label: compTrack.label }, false, hasCompRef),
          });
        });
      }

      if (input.autoAdvance && resolvedPrePlan.worstCaseCompletionSheets.length > 0) {
        const phantomTrack = resolvedPrePlan.companionTracks.find((t) => t.kind === 'phantom_avatar' && t.policy === 'redesign');
        const hasPhantomRef = Boolean(phantomTrack && companionRefSet.has(phantomTrack.assetId));
        const phantomNote = buildCompanionSheetPromptExtra(
          phantomTrack ? { kind: phantomTrack.kind, label: phantomTrack.label } : { kind: 'phantom_avatar', label: '守护法相' },
          true,
          hasPhantomRef,
        );
        resolvedPrePlan.worstCaseCompletionSheets.forEach((plan, optIdx) => {
          emitPlannedSheetPreview(plan, {
            id: `composer-phantom-completion-${optIdx + 1}`,
            slotKey: `phantom-completion:${optIdx}`,
            tabLabel: `可选补全 ${optIdx + 1}`,
            titlePrefix: `可选法相补全版 ${optIdx + 1}`,
            sameTrackIndex: optIdx,
            isCompanionTrack: true,
            hasCompanionRef: hasPhantomRef,
            trackRole: 'phantom-completion',
            ...(phantomTrack?.assetId ? { trackEntityId: phantomTrack.assetId } : {}),
            status: ' deferred',
            trackNote: phantomNote,
          });
        });
      }

      const weaponUnitLabelMap = new Map(
        (resolvedDna?.weaponGroups ?? []).flatMap((g) => g.units.map((u) => [u.regionName, u.label] as const)),
      );
      const totalPlannedWeaponRequests = singleLegacyWeapon && resolvedPrePlan.weaponRequests > 0
        ? 1
        : resolvedPrePlan.weaponTracks.reduce(
            (sum, t) => sum + (t.dedicatedWeaponRequests > 0 ? Math.max(1, t.dedicatedRigidUnits.length) : 0),
            0,
          );

      let weaponOffset = 0;
      for (const wTrack of resolvedPrePlan.weaponTracks) {
        if (wTrack.dedicatedWeaponRequests <= 0) continue;
        const isAutoTheme = wTrack.policy === 'auto_theme';
        const hasWpnPic = wTrack.policy === 'custom_ref' && Boolean(input.hasWeaponReference);
        const roles = weaponRolesForContext({
          hasWeaponPicture: hasWpnPic,
          hasDesign: willHaveDesign,
        });

        if (singleLegacyWeapon && !isAutoTheme && wTrack.dedicatedRigidUnits.length <= 1) {
          const regionName = wTrack.dedicatedRigidUnits[0] ?? singleLegacyWeapon;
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
            id: totalPlannedWeaponRequests > 1 ? `composer-weapon-${weaponOffset + 1}` : 'composer-weapon',
            slotKey: `weapon:${weaponOffset}`,
            tabLabel: totalPlannedWeaponRequests > 1 ? `武器换形 ${weaponOffset + 1}` : '武器换形',
            title: `武器按参考图换形（${regionName}）`,
            outputKind: 'reskin-weapon',
            outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-weapon'],
            size: '1024×1024',
            backgroundColor: sheetBg,
            backgroundApproximate: true,
            images: compiled.images,
            userInstruction: cleanPrompt,
            finalPrompt: compiled.finalPrompt,
            regions: [regionName],
            status: 'upcoming',
          });
          weaponOffset += 1;
          continue;
        }

        const unitRegions = wTrack.dedicatedRigidUnits.length > 0 ? wTrack.dedicatedRigidUnits : [wTrack.label];
        for (const regionName of unitRegions) {
          const rawUnitLabel = weaponUnitLabelMap.get(regionName) ?? resolvedPrePlan.partMetaByRegion[regionName]?.label ?? regionName;
          const weaponExtra = buildMultiWeaponPromptExtra({ regionName, label: rawUnitLabel }, isAutoTheme);
          const weaponPrompt = [cleanPrompt, weaponExtra].filter(Boolean).join('\n');
          const compiled = compileReskinPreviewPrompt({
            outputKind: 'reskin-weapon',
            roles,
            userPrompt: weaponPrompt,
            width: 1024,
            height: 1024,
            backgroundColor: sheetBg,
            stylePresetId: input.stylePresetId,
            stylePrompt: input.stylePrompt,
          });
          items.push({
            id: `composer-weapon-${weaponOffset + 1}`,
            slotKey: `weapon:${weaponOffset}`,
            tabLabel: totalPlannedWeaponRequests > 1 ? `武器换形 ${weaponOffset + 1}` : '武器换形',
            title: `${isAutoTheme ? '武器按主题自动配武' : '武器换形'}（${regionName}）`,
            outputKind: 'reskin-weapon',
            outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-weapon'],
            size: '1024×1024',
            backgroundColor: sheetBg,
            backgroundApproximate: true,
            images: compiled.images,
            userInstruction: weaponPrompt,
            finalPrompt: compiled.finalPrompt,
            regions: [regionName],
            status: 'upcoming',
          });
          weaponOffset += 1;
        }
      }

      return {
        immediateSend: input.autoAdvance || startAtDesign || startAtPose,
        items,
        prePlan: resolvedPrePlan,
      };
    }

    const skip = firstGenerationSkippedWeapons(input.template, input.partMode, hasWeaponRef);
    const sheetPlans = estimateFirstGenerationSheets(
      input.template,
      input.partMode,
      skip.size ? skip : undefined,
    );
    const weaponRegionSet = new Set(classifyParts(input.template).filter((p) => p.lane === 'weapon').map((p) => p.regionName));
    const directOnSheetWeaponRef = hasWeaponRef && !startAtDesign && !reshapedWeaponOf(input.template);

    sheetPlans.forEach((plan, index) => {
      const slotNote = outputKind === 'reskin-sheet-free' ? freeSheetSlotNote(plan) : '';
      const promptText = [cleanPrompt, slotNote].filter(Boolean).join('\n');
      const hasWeaponSlotOnSheet = directOnSheetWeaponRef && plan.slots.some((s) => weaponRegionSet.has(s.regionName));
      const baseExtraRole = hasWeaponSlotOnSheet ? 'reskin-part-reference' : (index > 0 ? 'reskin-style-anchor' : null);
      const extraRole = hasWeaponSlotOnSheet
        ? 'reskin-part-reference'
        : shouldAttachOriginalStyleAnchorForSheet({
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

/** Shared Chinese prompt directive for Mode A 1-shot composite multi-view pose (`1536x1024`), shared between `promptPreview.ts` and `runner/generation.ts`. */
export function buildMultiViewPosePromptExtra(
  panels: readonly { viewGroupId: string; view: string; label: string }[],
): string {
  const describePanel = (p: { view: string; label: string }, idx: number): string => {
    const pos = idx === 0 ? '最左侧' : idx === panels.length - 1 ? '最右侧' : '中间';
    if (p.view === 'back') {
      return `第 ${idx + 1} 格（${pos} · 纯背面视角）：严格按图1该格的动作姿态、大小落位与背影朝向绘制该角色的纯背面（后脑勺发型、发饰背面、背部衣领、后背服装与背影腿脚），严禁画出正面五官、正脸或前胸纹样`;
    }
    if (p.view === 'side_right') {
      return `第 ${idx + 1} 格（${pos} · 朝向画面右侧的侧面动作图 →）：侧脸轮廓、鼻尖、眼睛、胸口、前伸手臂与前迈脚尖必须全部明确朝向画面右侧（→），后脑勺与披散长发位于画面左侧，并严格复现图1中格的动态前倾/迈步姿势；即使图2三视图设定图里的侧面图朝向画面左侧，也必须水平转绘为朝向画面右侧（→），严禁照抄图2朝左静止站立的侧面图`;
    }
    if (p.view === 'side_left') {
      return `第 ${idx + 1} 格（${pos} · 朝向画面左侧的侧面动作图 ←）：侧脸轮廓、鼻尖、眼睛、胸口、前伸手臂与前迈脚尖必须全部明确朝向画面左侧（←），后脑勺与披散长发位于画面右侧，并严格复现图1中格的动态前倾/迈步姿势；即使图2三视图设定图里的侧面图朝向画面右侧，也必须水平转绘为朝向画面左侧（←），严禁照抄图2朝右静止站立的侧面图`;
    }
    return `第 ${idx + 1} 格（${pos} · ${p.label || '正面主视角'}）：严格按图1该格的站姿、四肢角度、头部朝向与画面大小落位绘制正面主视角全身角色`;
  };
  return [
    `【多视角同姿势拼板（共 ${panels.length} 格横排）】图1从左到右依次包含同一名角色在 ${panels.length} 个不同机位视角下的姿态底图，请在对应格子的完全相同位置、相同人物身高比例与动作姿态上，一次绘出同一名新角色的 ${panels.length} 个视角全身图：`,
    ...panels.map((p, i) => `- ${describePanel(p, i)}；`),
    '要求：全部格子均为同一名角色，人物身高、动作与朝向严格对齐图1对应灰阶底图（切勿照抄图2相反方向的侧面或静止站姿），画风、勾线粗细、发色、肤色、服装材质与配色必须 100% 统一连贯；各格人物之间留出干净纯色间距、互不重叠、全部双手空手（不画武器、不画伴生悬浮法器/灯笼），严禁保留任何灰阶底色、旧模板狐尾/兽耳、假人头球体或十字线。',
  ].join('\n');
}

/** Shared Chinese prompt directive for a single secondary-view (`back` / `side_*`) pose redraw. */
export function buildSingleSecondaryViewPosePromptExtra(viewGroup: { view: string; label: string }): string {
  if (viewGroup.view === 'back') {
    return '【独立背面同姿势图】图1是该模板的纯背面姿态灰阶底图。请严格按照图1的背影姿势、朝向与落位，绘制目标角色的纯背面全身造型（后脑勺发型、发饰背面、后背衣领、背部衣褶/披风、后裙摆与双腿鞋靴背面），严禁画出正脸五官或前胸纹样；双手保持空手，严禁残留灰阶底色或旧模板原色。';
  }
  const dir = viewGroup.view === 'side_left' ? '画面左侧（←）' : '画面右侧（→）';
  const backDir = viewGroup.view === 'side_left' ? '画面右侧' : '画面左侧';
  const oppDir = viewGroup.view === 'side_left' ? '右侧' : '左侧';
  return `【独立侧面同姿势图（${viewGroup.label}）】图1是该模板朝向${dir}的侧面姿态灰阶底图。侧脸轮廓、鼻尖、眼睛、胸口与双脚鞋尖必须全部明确朝向${dir}，后脑勺与披散长发位于${backDir}，并严格复现图1的动态姿势与肢体角度；即使三视图设定图里的侧面朝向${oppDir}，也必须水平转绘为朝向${dir}，严禁画成正脸或照抄反方向侧面；双手保持空手，严禁残留灰阶底色、假人头球体或旧模板原色。`;
}

/** Previews the exact prompt that clicking `生成同姿势图` or `再画一次` on the Pose step will send (for either protagonist or a companion pose track). */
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
  /** Optional pose track entity ID (`null` / `'protagonist'` for protagonist, or `companion.assetId` for a companion track). */
  trackEntityId?: string | null;
  /** Optional companion asset metadata when previewing a companion pose track (`companion-pose`). */
  companion?: { assetId: string; kind: string; label: string } | null;
  /** Optional template for auto-resolving companion metadata from `TemplateDnaV23` when only `trackEntityId` is passed. */
  template?: StaticTemplate | null;
  /** Optional major view panels (`front` + `side_*` + `back`) when `record.multiViewPoseMode === 'composite'` is active. */
  multiViewPanels?: readonly { viewGroupId: string; view: string; label: string }[];
}): ReskinPromptPreviewItem {
  const { record } = input;
  const effectiveEntityId = input.companion?.assetId
    ?? (input.trackEntityId && input.trackEntityId !== 'protagonist' ? input.trackEntityId : null);
  const resolvedDna = input.template ? resolveTemplateDnaForPlan(input.template) : null;
  let resolvedCompanion: { assetId: string; kind: string; label: string } | null = input.companion ?? null;
  if (!resolvedCompanion && effectiveEntityId && resolvedDna) {
    const found = resolvedDna.companions.find((c) => c.assetId === effectiveEntityId);
    if (found) resolvedCompanion = { assetId: found.assetId, kind: found.kind, label: found.label };
  }
  if (!resolvedCompanion && effectiveEntityId) {
    const inferredKind = /kl|kulou|faxiang|phantom|ghost|demon/iu.test(effectiveEntityId)
      ? 'phantom_avatar'
      : /niao|bird|wing/iu.test(effectiveEntityId)
        ? 'pet_bird'
        : 'mount';
    resolvedCompanion = { assetId: effectiveEntityId, kind: inferredKind, label: effectiveEntityId };
  }
  const pureCreature = !resolvedCompanion && isPureCreatureTemplate(input.template, resolvedDna);

  const defaultBg = record.pipelineVersion === 2 ? STUDIO_MID_GRAY_HEX : DEFAULT_PREVIEW_BG;
  const matchingPoses = resolvedCompanion
    ? record.requests.filter((r) => r.kind === 'pose' && r.trackEntityId === resolvedCompanion!.assetId)
    : record.requests.filter((r) => r.kind === 'pose' && r.trackRole !== 'companion-pose');
  const lastPose = matchingPoses.at(-1) ?? record.requests.filter((r) => r.kind === 'pose').at(-1);
  const lastDesign = record.design != null ? record.requests[record.design] : null;
  const bg = input.backgroundColor ?? lastPose?.plan.backgroundColor ?? lastDesign?.plan.backgroundColor ?? defaultBg;
  const designNote = record.design != null ? (record.requests[record.design]?.note ?? '') : '';
  const baseEarlyPrompt = buildEarlyUserPrompt('pose', record.userPrompt, input.note, designNote);
  const hasBasePose = input.basePoseIndex != null
    && record.requests[input.basePoseIndex]?.kind === 'pose'
    && record.requests[input.basePoseIndex]?.status === 'received';
  const classicFacing = input.template?.custom?.rigProfile?.facing
    ?? (input.template?.custom?.faces === 'left' ? 'left' : undefined);
  const useMannequin = resolvedCompanion ? false : usesMannequinPoseGuide(record);
  const templateViewGroups = input.multiViewPanels && input.multiViewPanels.length >= 2
    ? input.multiViewPanels
    : (input.template?.custom?.rigProfile?.viewGroups
      ?.filter((g) => g.role !== 'local_variant')
      .slice(0, 3)
      .map((g) => ({ viewGroupId: g.id, view: g.view, label: g.label })) ?? []);
  const useCompositeMultiView = Boolean(
    record.multiViewPoseMode === 'composite'
    && record.pipelineVersion !== 2
    && !resolvedCompanion
    && !useMannequin
    && !pureCreature
    && templateViewGroups.length >= 2,
  );
  const plan = useCompositeMultiView
    ? { sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: bg, detailLossWarning: false, slots: [] }
    : planPoseRequest(bg);
  const facingOverride = !resolvedCompanion && !hasBasePose && !useCompositeMultiView ? poseFacingOverridePrompt(classicFacing) : '';
  const hasCompanionRef = Boolean(resolvedCompanion && record.companionReferenceAssetIds?.includes(resolvedCompanion.assetId));
  const creatureExtra = !resolvedCompanion && !useMannequin && pureCreature ? PURE_CREATURE_POSE_EXTRA : '';
  const multiViewExtra = useCompositeMultiView ? buildMultiViewPosePromptExtra(templateViewGroups) : '';
  const userInstruction = resolvedCompanion
    ? [baseEarlyPrompt, buildCompanionPosePromptExtra(resolvedCompanion, hasCompanionRef)].filter(Boolean).join('\n')
    : [baseEarlyPrompt, multiViewExtra, facingOverride, creatureExtra].filter(Boolean).join('\n');
  const outputKind: ReskinOutputKind = useMannequin ? 'reskin-pose-master' : 'reskin-pose';
  const hasExtraRef = Boolean(input.hasExtraReference && !input.extraReferenceDuplicate);
  const attachPoseStyleAnchor = !hasCompanionRef && shouldAttachOriginalStyleAnchorForPose({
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
      hasCompanionRef ? 'reskin-target-companion' : (record.design != null ? 'reskin-design-sheet' : 'reskin-target-character'),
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
    isPureCreature: pureCreature,
    companionPose: resolvedCompanion,
  });
  const finalPosePrompt = resolvedCompanion
    ? rewritePosePromptForCompanion(compiled.finalPrompt, resolvedCompanion, hasCompanionRef)
    : compiled.finalPrompt;
  const modeLabel = resolvedCompanion
    ? (hasBasePose
      ? `局部微调${resolvedCompanion.label}姿态图`
      : input.isRedraw
        ? `彻底重抽${resolvedCompanion.label}姿态图`
        : `生成${resolvedCompanion.label}同姿势图`)
    : useCompositeMultiView
      ? (hasBasePose ? '局部微调多视角同姿势拼板' : input.isRedraw ? '彻底重抽多视角拼板' : `生成多视角同姿势拼板（${templateViewGroups.length} 视角）`)
      : (hasBasePose ? '局部微调当前同姿势图' : input.isRedraw ? '彻底重抽同姿势图' : '生成同姿势图');
  return {
    id: resolvedCompanion ? `step-pose-companion-${resolvedCompanion.assetId}` : 'step-pose-next',
    slotKey: resolvedCompanion ? `pose:companion:${resolvedCompanion.assetId}` : 'pose',
    tabLabel: `即将发送（${modeLabel}）`,
    title: `${modeLabel} · 即将发送的提示词`,
    outputKind,
    outputKindLabel: RESKIN_OUTPUT_KIND_LABELS[outputKind],
    size: `${plan.width}×${plan.height}`,
    backgroundColor: plan.backgroundColor,
    backgroundApproximate: !input.backgroundColor,
    images: compiled.images,
    userInstruction,
    finalPrompt: finalPosePrompt,
    ...(resolvedCompanion
      ? { trackRole: 'companion-pose' as const, trackEntityId: resolvedCompanion.assetId }
      : (resolvedDna?.companions.length ? { trackRole: 'protagonist-pose' as const } : {})),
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
  const dna = resolveTemplateDnaForPlan(template);
  const companionById = new Map((dna?.companions ?? []).map((c) => [c.assetId, c]));
  const weaponUnitByRegion = new Map(
    (dna?.weaponGroups ?? []).flatMap((g) => g.units.map((u) => [u.regionName, u] as const)),
  );
  const effectiveWeaponPolicy: ReskinWeaponPolicy =
    record.weaponPolicy
    ?? record.userConfig?.weaponPolicy
    ?? (record.hasWeaponReference ? 'custom_ref' : 'keep_original');
  const recordWithCompPoses = record as ReskinRunRecord & { companionPoses?: Record<string, number> };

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
    const isPhantomCompletion = request.trackRole === 'phantom-completion';
    const isCompanionSheet = request.trackRole === 'companion-sheet' || isPhantomCompletion;
    const compMeta = isCompanionSheet
      ? ((request.trackEntityId ? companionById.get(request.trackEntityId) : undefined)
        ?? {
          kind: isPhantomCompletion ? 'phantom_avatar' : 'mount',
          label: isPhantomCompletion ? '守护法相' : (request.trackEntityId || '副主体'),
        })
      : null;
    const hasCompanionRef = Boolean(
      isCompanionSheet && request.trackEntityId && record.companionReferenceAssetIds?.includes(request.trackEntityId),
    );
    const compSheetExtra = compMeta ? buildCompanionSheetPromptExtra(compMeta, isPhantomCompletion, hasCompanionRef) : '';
    const isSecondaryView = !isCompanionSheet && Boolean(
      request.viewKind && request.viewKind !== 'front' && request.viewKind !== 'local_variant',
    );
    const viewPoseIdx = isSecondaryView && request.viewGroupId ? record.viewPoses?.[request.viewGroupId] : undefined;
    const viewPoseReq = viewPoseIdx !== undefined ? record.requests[viewPoseIdx] : undefined;
    const hasOwnViewPose = Boolean(
      isSecondaryView
      && viewPoseReq?.status === 'received'
      && (
        viewPoseReq.viewGroupId === request.viewGroupId
        || viewPoseReq.multiViewPanels?.some((p) => p.viewGroupId === request.viewGroupId)
      ),
    );
    const viewNote = isSecondaryView ? viewSheetPromptNote(request.viewKind, hasOwnViewPose) : '';
    const slotNote = outputKind === 'reskin-sheet-free'
      ? [
        freeSheetSlotNote(plan),
        ...(!isCompanionSheet ? [slotAlignmentSheetNote(plan, record.slotAlignment)] : []),
      ].filter(Boolean).join('\n')
      : '';
    const promptText = [record.userPrompt, compSheetExtra, viewNote, slotNote].filter(Boolean).join('\n');
    const hasAiDesign = Boolean(record.design != null && !record.requests[record.design]?.uploaded);
    const waveDedicatedWeaponRegions = new Set<string>(
      waveWeapons.flatMap((w) => producedRegionsOf(w.request)),
    );
    if (waveWeapons.length === 0 && allSheetsReceived && reshapedWeaponOf(template)) {
      waveDedicatedWeaponRegions.add(reshapedWeaponOf(template)!);
    }
    const weaponRegionSet = new Set([
      ...classifyParts(template).filter((p) => p.lane === 'weapon').map((p) => p.regionName),
      ...weaponUnitByRegion.keys(),
    ]);
    const hasWeaponSlotOnSheet = !isCompanionSheet
      && effectiveWeaponPolicy === 'custom_ref'
      && Boolean(record.hasWeaponReference && !hasAiDesign)
      && plan.slots.some((s) => weaponRegionSet.has(s.regionName) && !waveDedicatedWeaponRegions.has(s.regionName));
    const hasPrevSameTrackSheet = waveSheets.slice(0, position).some(
      (s) => !s.request.dualDomainKind
        && (s.request.trackRole ?? 'protagonist') === (request.trackRole ?? 'protagonist')
        && (s.request.trackEntityId ?? null) === (request.trackEntityId ?? null),
    );
    const baseExtra = hasWeaponSlotOnSheet ? 'reskin-part-reference' : (hasPrevSameTrackSheet ? 'reskin-style-anchor' : null);
    const extraRole = hasWeaponSlotOnSheet
      ? 'reskin-part-reference'
      : (!hasCompanionRef && shouldAttachOriginalStyleAnchorForSheet({
          styleLockActive: styleActive,
          hasAiDesignOrPose,
          existingExtraRole: baseExtra,
        }))
        ? 'reskin-style-anchor'
        : baseExtra;
    const compPoseIdx = isCompanionSheet && request.trackEntityId
      ? recordWithCompPoses.companionPoses?.[request.trackEntityId]
      : undefined;
    const hasPoseForSheet = isCompanionSheet
      ? (compPoseIdx !== undefined
        || record.requests.some(
          (r) => r.kind === 'pose'
            && r.trackRole === 'companion-pose'
            && (!request.trackEntityId || r.trackEntityId === request.trackEntityId)
            && r.status === 'received',
        )
        || (recordWithCompPoses.companionPoses === undefined && hasPose && !hasCompanionRef))
      : hasPose;
    const designLeadsPose = Boolean(isSecondaryView && !hasOwnViewPose && hasPoseForSheet && !input.poseEqualsCharacter);
    const roles = sheetRolesForContext({
      hasPose: hasPoseForSheet,
      poseEqualsCharacter: isCompanionSheet ? false : input.poseEqualsCharacter,
      hasDesign,
      hasCompanionRef,
      designLeadsPose,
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
    const sheetTabPrefix = request.trackRole === 'companion-sheet'
      ? `${compMeta?.label ?? '副主体'}版`
      : request.trackRole === 'phantom-completion'
        ? '法相补全'
        : isSecondaryView
          ? `${viewLabelChinese(request.viewKind!)}部件版`
          : '部件版';
    items.push({
      id: `sheet-req-${index}`,
      slotKey: `sheet:${position}`,
      tabLabel: waveSheets.length > 1 ? `${sheetTabPrefix} ${position + 1}` : sheetTabPrefix,
      title: `${sheetTabPrefix} ${position + 1}（${RESKIN_OUTPUT_KIND_LABELS[outputKind]} · ${regions.length} 个部件）`,
      outputKind,
      outputKindLabel: RESKIN_OUTPUT_KIND_LABELS[outputKind],
      size: `${plan.width}×${plan.height}`,
      backgroundColor: plan.backgroundColor,
      images: compiled.images,
      userInstruction: promptText,
      finalPrompt: compiled.finalPrompt,
      regions,
      ...(request.trackRole ? { trackRole: request.trackRole } : {}),
      ...(request.trackEntityId ? { trackEntityId: request.trackEntityId } : {}),
      status: 'upcoming',
    });
  });

  if (waveWeapons.length > 0) {
    waveWeapons.forEach(({ request, index }, offset) => {
      if (!allSheetsReceived && request.status !== 'pending' && request.status !== 'sent') return;
      const plan = request.plan;
      const regions = producedRegionsOf(request);
      const isAutoTheme = effectiveWeaponPolicy === 'auto_theme';
      const hasWeaponPicture = effectiveWeaponPolicy === 'custom_ref' && Boolean(record.hasWeaponReference);
      const roles = weaponRolesForContext({
        hasWeaponPicture,
        hasDesign,
      });
      const primaryRegion = regions[0] || reshapedWeaponOf(template) || 'weapon';
      const isMultiOrAuto = request.trackRole === 'multi-weapon' || isAutoTheme;
      const unitMeta = weaponUnitByRegion.get(primaryRegion);
      const weaponExtra = isMultiOrAuto
        ? buildMultiWeaponPromptExtra({ regionName: primaryRegion, label: unitMeta?.label ?? primaryRegion }, isAutoTheme)
        : '';
      const weaponPrompt = [record.userPrompt, weaponExtra].filter(Boolean).join('\n');
      const compiled = compileReskinPreviewPrompt({
        outputKind: 'reskin-weapon',
        roles,
        userPrompt: weaponPrompt,
        width: plan.width,
        height: plan.height,
        backgroundColor: plan.backgroundColor,
        stylePresetId: record.stylePresetId,
        stylePrompt: record.stylePrompt,
      });
      items.push({
        id: `weapon-req-${index}`,
        slotKey: `weapon:${offset}`,
        tabLabel: waveWeapons.length > 1 ? `武器换形 ${offset + 1}` : '武器换形',
        title: `${isAutoTheme ? '武器按主题自动配武' : '武器按参考图换形'}（${regions.join('、') || primaryRegion}）`,
        outputKind: 'reskin-weapon',
        outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-weapon'],
        size: `${plan.width}×${plan.height}`,
        backgroundColor: plan.backgroundColor,
        images: compiled.images,
        userInstruction: weaponPrompt,
        finalPrompt: compiled.finalPrompt,
        regions,
        status: 'upcoming',
      });
    });
  } else if (allSheetsReceived && (record.hasWeaponReference || effectiveWeaponPolicy === 'auto_theme') && reshapedWeaponOf(template)) {
    const weaponRegion = reshapedWeaponOf(template)!;
    const isAutoTheme = effectiveWeaponPolicy === 'auto_theme';
    const hasWeaponPicture = effectiveWeaponPolicy === 'custom_ref' && Boolean(record.hasWeaponReference);
    const bg = waveSheets[0]?.request.plan.backgroundColor ?? DEFAULT_PREVIEW_BG;
    const roles = weaponRolesForContext({ hasWeaponPicture, hasDesign });
    const unitMeta = weaponUnitByRegion.get(weaponRegion);
    const weaponExtra = isAutoTheme
      ? buildMultiWeaponPromptExtra({ regionName: weaponRegion, label: unitMeta?.label ?? weaponRegion }, true)
      : '';
    const weaponPrompt = [record.userPrompt, weaponExtra].filter(Boolean).join('\n');
    const compiled = compileReskinPreviewPrompt({
      outputKind: 'reskin-weapon',
      roles,
      userPrompt: weaponPrompt,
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
      title: `${isAutoTheme ? '武器按主题自动配武' : '武器按参考图换形'}（${weaponRegion}）`,
      outputKind: 'reskin-weapon',
      outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-weapon'],
      size: '1024×1024',
      backgroundColor: bg,
      images: compiled.images,
      userInstruction: weaponPrompt,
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
  const scopeLine = scopedLabels.length
    ? `【本次重画槽位：${scopedLabels.map((lbl) => {
        const zh = chineseSlotLabelOf(lbl);
        return zh && zh !== lbl ? `${lbl}（${zh}）` : lbl;
      }).join('、')}】`
    : '';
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

  const dna = resolveTemplateDnaForPlan(template);
  const legacySingleWeapon = reshapedWeaponOf(template);
  const rigidDnaUnits = new Map<string, { regionName: string; label: string }>();
  for (const grp of dna?.weaponGroups ?? []) {
    for (const unit of grp.units) {
      if (unit.strategy === 'rigid_free_reshape') {
        rigidDnaUnits.set(unit.regionName, { regionName: unit.regionName, label: unit.label });
      }
    }
  }
  const effectiveWeaponPolicy: ReskinWeaponPolicy =
    record.weaponPolicy
    ?? record.userConfig?.weaponPolicy
    ?? (record.hasWeaponReference ? 'custom_ref' : 'keep_original');
  const hasCustomPartRef = Boolean(input.hasPartReference && !input.partReferenceDuplicate);
  const weaponReshapeContextActive = Boolean(
    record.hasWeaponReference
    || input.hasPartReference
    || effectiveWeaponPolicy === 'auto_theme',
  );
  const isDedicatedWeaponRepaint = (regionName: string): boolean => {
    if (regionName !== legacySingleWeapon && !rigidDnaUnits.has(regionName)) return false;
    if (weaponReshapeContextActive) return true;
    const pickedIdx = record.picks?.[regionName];
    return typeof pickedIdx === 'number' && pickedIdx >= 0 && record.requests[pickedIdx]?.kind === 'weapon';
  };

  const weaponRegions: string[] = [];
  const weaponRegionsSet = new Set<string>();
  for (const region of selectedRegions) {
    if (isDedicatedWeaponRepaint(region) && !weaponRegionsSet.has(region)) {
      weaponRegionsSet.add(region);
      weaponRegions.push(region);
    }
  }
  const sheetRegions = selectedRegions.filter((region) => !weaponRegionsSet.has(region));

  const effectiveCompPolicies = record.companionPolicies ?? record.userConfig?.companionPolicies ?? {};
  const companionByRegion = new Map<string, CompanionAsset>();
  for (const comp of dna?.companions ?? []) {
    const policy = effectiveCompPolicies[comp.assetId] ?? comp.defaultPolicy;
    if (policy === 'redesign' || policy === 'harmonize') {
      for (const rName of comp.activeRegions) companionByRegion.set(rName, comp);
      for (const rName of comp.regions) {
        if (!companionByRegion.has(rName)) companionByRegion.set(rName, comp);
      }
    }
  }

  const protagonistSheetRegions = sheetRegions.filter((r) => !companionByRegion.has(r));
  const companionRegionsByAsset = new Map<string, { comp: CompanionAsset; regions: string[] }>();
  for (const r of sheetRegions) {
    const comp = companionByRegion.get(r);
    if (!comp) continue;
    let bucket = companionRegionsByAsset.get(comp.assetId);
    if (!bucket) {
      bucket = { comp, regions: [] };
      companionRegionsByAsset.set(comp.assetId, bucket);
    }
    bucket.regions.push(r);
  }

  const fallbackBg = input.backgroundColor ?? pickBackgroundColor([], hueWordsIn(input.note));
  const bgApprox = !input.backgroundColor;

  const labelsMap = input.slotLabels
    ? new Map(Object.entries(input.slotLabels))
    : buildSlotLabels(template, classifyParts(template), undefined, undefined, undefined, record.customSlotLabels);

  const sizeList = partMode === 'free' ? input.freeSizes : input.templateSizes;
  const sheetOptions = partMode === 'free'
    ? { labels: labelsMap, labelBand: LABEL_BAND_PX, minShortSide: FREE_MIN_SHORT_SIDE, maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET }
    : undefined;

  const plannedTrackSheets: Array<{
    plan: SheetPlan;
    trackRole?: 'phantom-completion' | 'companion-sheet';
    comp?: CompanionAsset;
  }> = [];

  if (protagonistSheetRegions.length > 0) {
    const protChosen = new Set(protagonistSheetRegions);
    const protSizes = sizeList.filter((entry) => protChosen.has(entry.regionName));
    if (protSizes.length > 0) {
      const protMaxSheets = partMode === 'free' ? freeSheetMaxCount(protSizes.length, FREE_MAX_SLOTS_PER_SHEET) : SHEET_MAX_COUNT;
      for (const plan of planSheets(protSizes, fallbackBg, protMaxSheets, sheetOptions)) {
        plannedTrackSheets.push({ plan });
      }
    }
  }

  for (const { comp, regions: compRegs } of companionRegionsByAsset.values()) {
    const compChosen = new Set(compRegs);
    const compSizes = sizeList.filter((entry) => compChosen.has(entry.regionName));
    if (compSizes.length > 0) {
      const trackRole = comp.kind === 'phantom_avatar' ? 'phantom-completion' : 'companion-sheet';
      const compMaxSheets = partMode === 'free' ? freeSheetMaxCount(compSizes.length, FREE_MAX_SLOTS_PER_SHEET) : SHEET_MAX_COUNT;
      for (const plan of planSheets(compSizes, fallbackBg, compMaxSheets, sheetOptions)) {
        plannedTrackSheets.push({ plan, trackRole, comp });
      }
    }
  }

  const completedGroup = latestCompletedSheetGroup(record.requests) ?? latestSheetGroup(record.requests);
  const allSheetRequests = record.requests.filter((r) => r.kind === 'sheet' && r.group === completedGroup);
  const sameModePlans = allSheetRequests.filter((r) => !r.trackRole && (r.partMode ?? 'template') === partMode).map((r) => r.plan);
  const allWavePlans = allSheetRequests.map((r) => r.plan);
  const hasProtagonistStyleAnchor = protagonistSheetRegions.length > 0 && Boolean(
    anchorPlan(sameModePlans, protagonistSheetRegions, fallbackBg) ?? anchorPlan(allWavePlans, protagonistSheetRegions, fallbackBg),
  );

  const baseText = repaintPrompt(record.userPrompt, input.note);
  const hasPose = record.pose != null;
  const hasDesign = record.design != null;
  const styleActive = isReskinStyleLockActive(record.stylePresetId, record.stylePrompt);
  const hasAiDesignOrPose = Boolean(
    (record.design != null && !record.requests[record.design]?.uploaded)
    || (record.pose != null && !record.requests[record.pose]?.uploaded),
  );
  const recordWithCompPoses = record as ReskinRunRecord & { companionPoses?: Record<string, number> };
  const items: ReskinPromptPreviewItem[] = [];

  plannedTrackSheets.forEach(({ plan, trackRole, comp }, index) => {
    const outputKind: ReskinOutputKind = partMode === 'free' ? 'reskin-sheet-free' : 'reskin-sheet';
    const isCompanionRepaint = Boolean(trackRole && comp);
    const hasCompanionRef = Boolean(isCompanionRepaint && comp && record.companionReferenceAssetIds?.includes(comp.assetId));
    const basePromptText = buildRepaintSheetPromptText({
      userPrompt: record.userPrompt,
      note: input.note,
      plan,
      slotAlignment: isCompanionRepaint ? null : record.slotAlignment,
      labels: labelsMap,
      hasPartReference: hasCustomPartRef,
      outputKind,
    });
    const promptText = isCompanionRepaint && comp
      ? [basePromptText, buildCompanionSheetPromptExtra({ kind: comp.kind, label: comp.label }, trackRole === 'phantom-completion', hasCompanionRef)].filter(Boolean).join('\n')
      : basePromptText;
    const baseExtra: 'reskin-part-reference' | 'reskin-style-anchor' | null =
      hasCustomPartRef
        ? 'reskin-part-reference'
        : (!isCompanionRepaint && hasProtagonistStyleAnchor)
          ? 'reskin-style-anchor'
          : null;
    const extraRole = !hasCompanionRef && shouldAttachOriginalStyleAnchorForSheet({
      styleLockActive: styleActive,
      hasAiDesignOrPose,
      existingExtraRole: baseExtra,
    })
      ? 'reskin-style-anchor'
      : baseExtra;
    const hasPoseForSheet = isCompanionRepaint && comp
      ? Boolean(
          recordWithCompPoses.companionPoses?.[comp.assetId] !== undefined
          || record.requests.some(
            (r) => r.kind === 'pose'
              && r.trackRole === 'companion-pose'
              && r.trackEntityId === comp.assetId
              && r.status === 'received',
          ),
        )
      : hasPose;
    const roles = sheetRolesForContext({
      hasPose: hasPoseForSheet,
      poseEqualsCharacter: isCompanionRepaint ? false : input.poseEqualsCharacter,
      hasDesign,
      hasCompanionRef,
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
    const displayRegions = regions.slice(0, 5).map((r) => {
      const lbl = (labelsMap.get(r) ?? '').trim();
      const zh = lbl ? chineseSlotLabelOf(lbl) : '';
      return zh && /[\u4e00-\u9fff]/u.test(zh) ? `${zh}（${lbl} · ${r}）` : r;
    });
    const tabLabel = isCompanionRepaint && comp
      ? (plannedTrackSheets.length > 1 ? `${comp.label}重画 ${index + 1}` : `${comp.label}重画`)
      : (plannedTrackSheets.length > 1 ? `重画版 ${index + 1}` : '重画部件版');
    const titlePrefix = isCompanionRepaint && comp
      ? `局部重画 · ${trackRole === 'phantom-completion' ? '守护法相' : '副主体'}（${comp.label}）`
      : `局部重画${plannedTrackSheets.length > 1 ? ` · 第 ${index + 1} 张` : ''}`;
    items.push({
      id: `repaint-sheet-${index + 1}`,
      slotKey: `repaint:sheet:${index}`,
      tabLabel,
      title: `${titlePrefix}（${regions.length} 个部件：${displayRegions.join('、')}${regions.length > 5 ? '…' : ''}）`,
      outputKind,
      outputKindLabel: RESKIN_OUTPUT_KIND_LABELS[outputKind],
      size: `${plan.width}×${plan.height}`,
      backgroundColor: plan.backgroundColor,
      backgroundApproximate: bgApprox,
      images: compiled.images,
      userInstruction: promptText,
      finalPrompt: compiled.finalPrompt,
      regions,
      ...(trackRole ? { trackRole } : {}),
      ...(comp?.assetId ? { trackEntityId: comp.assetId } : {}),
      status: 'upcoming',
    });
  });

  weaponRegions.forEach((weaponRegion, wIdx) => {
    const hasWeaponPic = Boolean(hasCustomPartRef || record.hasWeaponReference);
    const isAutoThemePrompt = !hasWeaponPic && effectiveWeaponPolicy === 'auto_theme';
    const isMultiWeaponUnit = !legacySingleWeapon || weaponRegions.length > 1 || isAutoThemePrompt;
    const unitMeta = rigidDnaUnits.get(weaponRegion);
    const weaponPrompt = isMultiWeaponUnit
      ? [
          baseText,
          buildMultiWeaponPromptExtra(
            { regionName: weaponRegion, label: unitMeta?.label ?? weaponRegion },
            isAutoThemePrompt,
          ),
        ].filter(Boolean).join('\n')
      : baseText;
    const roles = weaponRolesForContext({
      hasWeaponPicture: hasWeaponPic,
      hasDesign,
    });
    const compiled = compileReskinPreviewPrompt({
      outputKind: 'reskin-weapon',
      roles,
      userPrompt: weaponPrompt,
      width: 1024,
      height: 1024,
      backgroundColor: fallbackBg,
      stylePresetId: record.stylePresetId,
      stylePrompt: record.stylePrompt,
    });
    items.push({
      id: weaponRegions.length > 1 ? `repaint-weapon-${wIdx + 1}` : 'repaint-weapon',
      slotKey: weaponRegions.length > 1 ? `repaint:weapon:${wIdx}` : 'repaint:weapon',
      tabLabel: weaponRegions.length > 1 ? `重画武器 ${wIdx + 1}` : '重画武器',
      title: `局部重画 · ${isAutoThemePrompt ? '武器按主题自动配武' : '武器换形'}（${weaponRegion}）`,
      outputKind: 'reskin-weapon',
      outputKindLabel: RESKIN_OUTPUT_KIND_LABELS['reskin-weapon'],
      size: '1024×1024',
      backgroundColor: fallbackBg,
      backgroundApproximate: bgApprox,
      images: compiled.images,
      userInstruction: weaponPrompt,
      finalPrompt: compiled.finalPrompt,
      regions: [weaponRegion],
      status: 'upcoming',
    });
  });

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
    if (request.trackRole === 'companion-pose') {
      return {
        tabLabel: `#${ordinal} 副主体姿态`,
        title: `第 ${ordinal} 次请求 · 副主体同姿势图${request.trackEntityId ? `（${request.trackEntityId}）` : ''}`,
      };
    }
    return {
      tabLabel: `#${ordinal} 同姿势图${sameKindBefore > 1 ? ` (${sameKindBefore})` : ''}`,
      title: `第 ${ordinal} 次请求 · 同姿势图（第 ${sameKindBefore} 张）`,
    };
  }
  if (request.kind === 'weapon') {
    const regs = producedRegionsOf(request);
    const isAutoTheme = (record.weaponPolicy ?? record.userConfig?.weaponPolicy) === 'auto_theme';
    return {
      tabLabel: `#${ordinal} 武器换形`,
      title: `第 ${ordinal} 次请求 · ${isAutoTheme ? '武器按主题自动配武' : '武器按参考图换形'}${regs.length ? `（${regs.join('、')}）` : ''}`,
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
    const slotMap = new Map((request.plan?.slots ?? []).map((s) => [s.regionName, s.label ?? '']));
    const displayRegs = regs.slice(0, 5).map((r) => {
      const lbl = (record.customSlotLabels?.[r] ?? slotMap.get(r) ?? '').trim();
      const zh = lbl ? chineseSlotLabelOf(lbl) : '';
      return zh && /[\u4e00-\u9fff]/u.test(zh) ? `${zh}（${lbl} · ${r}）` : r;
    });
    return {
      tabLabel: `#${ordinal} 局部重画`,
      title: `第 ${ordinal} 次请求 · 局部重画（${regs.length} 个部件：${displayRegs.join('、')}${regs.length > 5 ? '…' : ''}）`,
    };
  }
  const waveSheets = record.requests
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.kind === 'sheet' && r.group === request.group);
  const sheetNo = waveSheets.findIndex((entry) => entry.i === index) + 1;
  const regs = producedRegionsOf(request);
  const sheetPrefix = request.trackRole === 'phantom-completion'
    ? '法相补全版'
    : request.trackRole === 'companion-sheet'
      ? '副主体部件版'
      : '部件版';
  return {
    tabLabel: `#${ordinal} ${sheetPrefix} ${sheetNo || 1}`,
    title: `第 ${ordinal} 次请求 · ${sheetPrefix} ${sheetNo || 1}（${regs.length} 个部件）`,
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
    else if (body.includes('坐骑/魂体') || body.includes('副主体参考图')) role = 'reskin-target-companion';
    else if (body.includes('用户上传')) role = 'reskin-part-reference';
    else if (body.includes('前序部件图') || body.includes('第 1 张已生成图') || body.includes('画风与笔触') || body.includes('面部与画风特写锚点图')) role = 'reskin-style-anchor';
    else if (body.includes('模板角色') || body.includes('拼装结构') || body.includes('模板部位方位') || body.includes('固定姿势底图') || body.includes('模板姿态底图')) role = 'reskin-assembly-guide';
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
      const hasCompanionRef = Boolean(
        request.trackRole === 'companion-pose'
        && request.trackEntityId
        && record.companionReferenceAssetIds?.includes(request.trackEntityId),
      );
      const attachAnchor = !hasCompanionRef && shouldAttachOriginalStyleAnchorForPose({
        styleLockActive: styleActive,
        hasAiDesign,
        hasSeparateOriginalCharacter: Boolean(record.hasSeparateOriginalCharacter),
        hasExtraReference: false,
      });
      roles = [
        'reskin-assembly-guide',
        ...(request.basePose != null ? ['reskin-pose-image' as const] : []),
        hasCompanionRef ? 'reskin-target-companion' : 'reskin-design-sheet',
        ...(attachAnchor ? ['reskin-style-anchor' as const] : []),
      ];
      const dNote = request.design != null ? (record.requests[request.design]?.note ?? '') : '';
      const basePosePrompt = buildEarlyUserPrompt('pose', record.userPrompt, request.note, dNote);
      if (request.trackRole === 'companion-pose') {
        const eid = request.trackEntityId ?? '副主体';
        const inferredKind = /kl|kulou|faxiang|phantom|ghost|demon/iu.test(eid)
          ? 'phantom_avatar'
          : /niao|bird|wing/iu.test(eid)
            ? 'pet_bird'
            : 'mount';
        userPrompt = [basePosePrompt, buildCompanionPosePromptExtra({ kind: inferredKind, label: eid }, hasCompanionRef)].filter(Boolean).join('\n');
      } else {
        userPrompt = basePosePrompt;
      }
    } else if (outputKind === 'reskin-weapon') {
      const effectivePolicy = record.weaponPolicy ?? record.userConfig?.weaponPolicy ?? (record.hasWeaponReference ? 'custom_ref' : 'keep_original');
      const isAutoTheme = effectivePolicy === 'auto_theme';
      roles = weaponRolesForContext({
        hasWeaponPicture: effectivePolicy === 'custom_ref' && Boolean(record.hasWeaponReference),
        hasDesign,
      });
      const baseWpn = request.group > 0 && request.note ? repaintPrompt(record.userPrompt, request.note) : record.userPrompt.trim();
      if (request.trackRole === 'multi-weapon' || isAutoTheme) {
        const reg = producedRegionsOf(request)[0] ?? 'weapon';
        userPrompt = [baseWpn, buildMultiWeaponPromptExtra({ regionName: reg, label: reg }, isAutoTheme)].filter(Boolean).join('\n');
      } else {
        userPrompt = baseWpn;
      }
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
      const sameTrackBefore = record.requests
        .slice(0, requestIndex)
        .some((r) => (
          r.kind === request.kind
          && r.group === request.group
          && !r.dualDomainKind
          && (r.trackRole ?? 'protagonist') === (request.trackRole ?? 'protagonist')
          && (r.trackEntityId ?? null) === (request.trackEntityId ?? null)
        ));
      const isPhantomComp = request.trackRole === 'phantom-completion';
      const isCompSheet = request.trackRole === 'companion-sheet' || isPhantomComp;
      const hasCompanionRef = Boolean(
        isCompSheet && request.trackEntityId && record.companionReferenceAssetIds?.includes(request.trackEntityId),
      );
      const baseExtra = sameTrackBefore || (request.kind === 'repaint' && !isCompSheet) ? 'reskin-style-anchor' : null;
      const extraRole = !hasCompanionRef && shouldAttachOriginalStyleAnchorForSheet({
        styleLockActive: styleActive,
        hasAiDesignOrPose,
        existingExtraRole: baseExtra,
      })
        ? 'reskin-style-anchor'
        : baseExtra;
      roles = sheetRolesForContext({
        hasPose,
        hasDesign,
        hasCompanionRef,
        extraRole,
      });
      const base = request.kind === 'repaint' ? repaintPrompt(record.userPrompt, request.note) : record.userPrompt.trim();
      const compExtra = isCompSheet
        ? buildCompanionSheetPromptExtra(
            { kind: isPhantomComp ? 'phantom_avatar' : 'mount', label: request.trackEntityId ?? '副主体' },
            isPhantomComp,
            hasCompanionRef,
          )
        : '';
      const slotNote = outputKind === 'reskin-sheet-free' ? freeSheetSlotNote(request.plan) : '';
      userPrompt = [base, compExtra, slotNote].filter(Boolean).join('\n');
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
    ...(request.trackRole ? { trackRole: request.trackRole } : {}),
    ...(request.trackEntityId ? { trackEntityId: request.trackEntityId } : {}),
    status,
    modelLabel: request.modelName ?? request.remoteModelId ?? record.remoteModelId ?? (record.fake ? '离线模拟' : null),
  };
}

export type PoseTrackReviewInput = {
  entityId: string | null;
  kind: string;
  poseTemplate: Blob | null;
  poseAiGuide?: Blob | null;
  poseImage: Blob | null;
  chosenIndex?: number | null;
  poses?: ReadonlyArray<{ index: number; image: Blob }>;
};

export type ReskinReviewImageSlots = {
  byRole: Partial<Record<ReskinReferenceRole, Blob | null | undefined>>;
  bySlotRole?: Record<string, Partial<Record<ReskinReferenceRole, Blob | null | undefined>>>;
  previousOutputBySlot?: Record<string, Blob | null | undefined>;
};

function findCompanionPoseTrack(
  poseTracks: ReadonlyArray<PoseTrackReviewInput> | null | undefined,
  entityId?: string | null,
  preferredKind?: string | null,
): PoseTrackReviewInput | null {
  if (!poseTracks || poseTracks.length === 0) return null;
  if (entityId) {
    const exact = poseTracks.find((t) => t.kind !== 'protagonist' && t.entityId === entityId);
    if (exact) return exact;
  }
  if (preferredKind) {
    const byKind = poseTracks.find((t) => t.kind === preferredKind);
    if (byKind) return byKind;
  }
  return poseTracks.find((t) => t.kind !== 'protagonist' && Boolean(t.entityId)) ?? null;
}

/**
 * Pure per-slot VLM review image router for the Composer (`SingleComposerPanel`),
 * ensuring an uploaded protagonist `own.pose` blob NEVER leaks into `pose:companion:*`,
 * `companion-sheet:*`, or `phantom-completion:*` slots.
 */
export function buildComposerReviewImages(input: {
  items: readonly ReskinPromptPreviewItem[];
  characterReference?: Blob | null;
  weaponReference?: Blob | null;
  companionReferences?: Readonly<Record<string, Blob | null | undefined>> | null;
  ownDesign?: Blob | null;
  ownPose?: Blob | null;
}): ReskinReviewImageSlots {
  const bySlotRole: Record<string, Partial<Record<ReskinReferenceRole, Blob | null | undefined>>> = {};
  const firstCompBlob = input.companionReferences
    ? Object.values(input.companionReferences).find((b): b is Blob => Boolean(b)) ?? null
    : null;
  for (const item of input.items) {
    const key = item.slotKey ?? item.id;
    const isCompanionItem = item.trackRole === 'companion-pose'
      || item.trackRole === 'companion-sheet'
      || item.trackRole === 'phantom-completion'
      || key.startsWith('pose:companion:')
      || key.startsWith('companion-sheet:')
      || key.startsWith('phantom-completion:');
    if (isCompanionItem) {
      const compBlob = (item.trackEntityId ? input.companionReferences?.[item.trackEntityId] : null) ?? firstCompBlob;
      if (compBlob) {
        bySlotRole[key] = { 'reskin-target-companion': compBlob };
      }
    } else if (input.ownPose) {
      bySlotRole[key] = { 'reskin-pose-image': input.ownPose };
    }
  }
  return {
    byRole: {
      'reskin-target-character': input.characterReference ?? null,
      'reskin-target-weapon': input.weaponReference ?? null,
      'reskin-target-companion': firstCompBlob,
      'reskin-design-sheet': input.ownDesign ?? null,
      'reskin-style-anchor': input.characterReference ?? null,
    },
    ...(Object.keys(bySlotRole).length > 0 ? { bySlotRole } : {}),
  };
}

/**
 * Pure per-slot VLM review image router for Step 2 (`poseReviewImages`),
 * binding `'pose'` to protagonist `poseAiGuide ?? poseTemplate` (and protagonist previous pose)
 * and `'pose:companion:' + trk.entityId` strictly to that companion's `poseAiGuide ?? poseTemplate`
 * (and that companion's previous `poseImage`), so Track 2 VLM review NEVER sees Track 1 protagonist images.
 */
export function buildPoseReviewImages(input: {
  poseTracks?: ReadonlyArray<PoseTrackReviewInput> | null;
  chosenIndexBySlot?: Readonly<Record<string, number | undefined>>;
  redrawModeBySlot?: Readonly<Record<string, 'edit' | 'reroll'>>;
  singleTrackGuide?: Blob | null;
  singleTrackPoseBlob?: Blob | null;
  singleTrackIsEditMode?: boolean;
  designSheet?: Blob | null;
  characterReference?: Blob | null;
  companionReferences?: Readonly<Record<string, Blob | null | undefined>> | null;
  extraReference?: Blob | null;
}): ReskinReviewImageSlots {
  const bySlotRole: Record<string, Partial<Record<ReskinReferenceRole, Blob | null | undefined>>> = {};
  const previousOutputBySlot: Record<string, Blob | null | undefined> = {};
  const firstCompBlob = input.companionReferences
    ? Object.values(input.companionReferences).find((b): b is Blob => Boolean(b)) ?? null
    : null;

  if (input.poseTracks && input.poseTracks.length > 0) {
    for (const trk of input.poseTracks) {
      const isProtag = trk.kind === 'protagonist' || !trk.entityId;
      const slotKey = isProtag ? 'pose' : `pose:companion:${trk.entityId}`;
      const guideBlob = isProtag
        ? (trk.poseAiGuide ?? trk.poseTemplate ?? input.singleTrackGuide ?? null)
        : (trk.poseAiGuide ?? trk.poseTemplate ?? null);
      const compRefBlob = !isProtag && trk.entityId ? (input.companionReferences?.[trk.entityId] ?? null) : null;
      const chosenIdx = input.chosenIndexBySlot && slotKey in input.chosenIndexBySlot
        ? input.chosenIndexBySlot[slotKey]
        : (trk.chosenIndex ?? trk.poses?.at(-1)?.index);
      const trkPoseBlob = (chosenIdx !== undefined ? trk.poses?.find((p) => p.index === chosenIdx)?.image : undefined)
        ?? trk.poseImage
        ?? null;
      const explicitMode = input.redrawModeBySlot?.[slotKey];
      if (explicitMode) {
        const isEdit = Boolean(trkPoseBlob && chosenIdx !== undefined && explicitMode === 'edit');
        bySlotRole[slotKey] = {
          'reskin-assembly-guide': guideBlob,
          'reskin-mannequin-guide': guideBlob,
          'reskin-pose-image': isEdit ? trkPoseBlob : null,
          ...(compRefBlob ? { 'reskin-target-companion': compRefBlob } : {}),
        };
        if (trkPoseBlob && !isEdit) {
          previousOutputBySlot[slotKey] = trkPoseBlob;
        }
      } else {
        bySlotRole[slotKey] = {
          'reskin-assembly-guide': guideBlob,
          'reskin-mannequin-guide': guideBlob,
          'reskin-pose-image': trkPoseBlob,
          ...(compRefBlob ? { 'reskin-target-companion': compRefBlob } : {}),
        };
        if (trkPoseBlob) {
          previousOutputBySlot[slotKey] = trkPoseBlob;
        }
      }
    }
    return {
      byRole: {
        'reskin-design-sheet': input.designSheet ?? null,
        'reskin-target-character': input.characterReference ?? null,
        'reskin-target-companion': firstCompBlob,
        'reskin-style-anchor': input.characterReference ?? null,
        'reskin-part-reference': input.extraReference ?? null,
      },
      bySlotRole,
      ...(Object.keys(previousOutputBySlot).length > 0 ? { previousOutputBySlot } : {}),
    };
  }

  bySlotRole.pose = {
    'reskin-assembly-guide': input.singleTrackGuide ?? null,
    'reskin-mannequin-guide': input.singleTrackGuide ?? null,
    'reskin-pose-image': input.singleTrackIsEditMode ? (input.singleTrackPoseBlob ?? null) : null,
  };
  if (input.singleTrackPoseBlob && !input.singleTrackIsEditMode) {
    previousOutputBySlot.pose = input.singleTrackPoseBlob;
  }
  return {
    byRole: {
      'reskin-design-sheet': input.designSheet ?? null,
      'reskin-target-character': input.characterReference ?? null,
      'reskin-target-companion': firstCompBlob,
      'reskin-style-anchor': input.characterReference ?? null,
      'reskin-part-reference': input.extraReference ?? null,
    },
    bySlotRole,
    ...(Object.keys(previousOutputBySlot).length > 0 ? { previousOutputBySlot } : {}),
  };
}

/**
 * Pure per-slot VLM review image router for Step 3 (`sheetsReviewImages`),
 * binding `'sheet:' + pos` on `phantom-completion` and `companion-sheet` requests strictly to that
 * companion's own `poseImage` (or companion `poseTemplate` fallback — NEVER `activeView.poseImage`),
 * `'reskin-parts-sheet'` to `sheets[pos]?.original`, and `'reskin-style-anchor'` to same-track received sheet
 * or original `characterReference` matching `runner/transport.ts` 1:1.
 */
export function buildSheetsReviewImages(input: {
  record: Pick<ReskinRunRecord, 'requests' | 'partMode'>;
  sheets: ReadonlyArray<{ original: Blob | null; current?: Blob | null }>;
  poseTracks?: ReadonlyArray<PoseTrackReviewInput> | null;
  poseImage?: Blob | null;
  poseTemplate?: Blob | null;
  poseAiGuide?: Blob | null;
  designSheet?: Blob | null;
  characterReference?: Blob | null;
  weaponReference?: Blob | null;
  companionReferences?: Readonly<Record<string, Blob | null | undefined>> | null;
  includePreviousOutputs?: boolean;
}): ReskinReviewImageSlots {
  const firstCompBlob = input.companionReferences
    ? Object.values(input.companionReferences).find((b): b is Blob => Boolean(b)) ?? null
    : null;
  const activeWave = latestSheetGroup(input.record.requests);
  const activeWaveSheets = input.record.requests.filter((r) => r.kind === 'sheet' && r.group === activeWave);
  const activeWaveWeapons = input.record.requests.filter((r) => r.kind === 'weapon' && r.group === activeWave);

  const protTrack = input.poseTracks?.find((t) => t.kind === 'protagonist' || !t.entityId) ?? null;
  const protPoseBlob = input.poseImage ?? protTrack?.poseImage ?? null;
  const protAiGuideBlob = input.poseAiGuide ?? protTrack?.poseAiGuide ?? input.poseTemplate ?? protTrack?.poseTemplate ?? null;
  const protTplGuideBlob = input.poseTemplate ?? protTrack?.poseTemplate ?? input.poseAiGuide ?? protTrack?.poseAiGuide ?? null;

  const bySlotRole: Record<string, Partial<Record<ReskinReferenceRole, Blob | null | undefined>>> = {};
  const previousOutputBySlot: Record<string, Blob | null | undefined> = {};

  const sheetCount = Math.max(input.sheets.length, activeWaveSheets.length);
  for (let pos = 0; pos < sheetCount; pos += 1) {
    const sheet = input.sheets[pos];
    const req = activeWaveSheets[pos];
    const slotKey = `sheet:${pos}`;
    const isPhantomCompletion = req?.trackRole === 'phantom-completion';
    const isCompanionSheet = isPhantomCompletion || req?.trackRole === 'companion-sheet';

    let prevSameTrackCurrent: Blob | null = null;
    if (req?.dualDomainKind === 'paperdoll') {
      for (let p = pos - 1; p >= 0; p -= 1) {
        if (activeWaveSheets[p]?.dualDomainKind === 'paperdoll' && input.sheets[p]?.current) {
          prevSameTrackCurrent = input.sheets[p]!.current ?? null;
          break;
        }
      }
    } else if (req && !req.dualDomainKind) {
      for (let p = pos - 1; p >= 0; p -= 1) {
        const earlier = activeWaveSheets[p];
        if (
          earlier
          && !earlier.dualDomainKind
          && (earlier.trackRole ?? 'protagonist') === (req.trackRole ?? 'protagonist')
          && (earlier.trackEntityId ?? null) === (req.trackEntityId ?? null)
          && input.sheets[p]?.current
        ) {
          prevSameTrackCurrent = input.sheets[p]!.current ?? null;
          break;
        }
      }
    }
    const styleAnchorBlob = prevSameTrackCurrent ?? input.characterReference ?? null;

    if (isCompanionSheet) {
      const compTrack = findCompanionPoseTrack(
        input.poseTracks,
        req?.trackEntityId,
        isPhantomCompletion ? 'phantom_avatar' : null,
      );
      const companionPoseBlob = compTrack?.poseImage ?? compTrack?.poseTemplate ?? compTrack?.poseAiGuide ?? null;
      const useFreeGuide = (req?.partMode ?? input.record.partMode) === 'free';
      const companionGuideBlob = useFreeGuide
        ? (compTrack?.poseAiGuide ?? compTrack?.poseTemplate ?? null)
        : (compTrack?.poseTemplate ?? compTrack?.poseAiGuide ?? null);
      const compRefBlob = (req?.trackEntityId ? input.companionReferences?.[req.trackEntityId] : null) ?? firstCompBlob;
      const slotMap: Partial<Record<ReskinReferenceRole, Blob | null | undefined>> = {
        'reskin-parts-sheet': sheet?.original ?? null,
        'reskin-pose-image': companionPoseBlob,
        'reskin-assembly-guide': companionGuideBlob,
        'reskin-style-anchor': styleAnchorBlob,
        ...(compRefBlob ? { 'reskin-target-companion': compRefBlob } : {}),
      };
      bySlotRole[slotKey] = slotMap;
      const sameTrackOffset = activeWaveSheets
        .slice(0, pos)
        .filter((s) => s.trackRole === req?.trackRole && (s.trackEntityId ?? null) === (req?.trackEntityId ?? null))
        .length;
      if (isPhantomCompletion) {
        bySlotRole[`phantom-completion:${sameTrackOffset}`] = slotMap;
      } else if (req?.trackEntityId) {
        bySlotRole[`companion-sheet:${req.trackEntityId}:${sameTrackOffset}`] = slotMap;
      }
    } else {
      const useFreeGuide = (req?.partMode ?? input.record.partMode) === 'free';
      bySlotRole[slotKey] = {
        'reskin-parts-sheet': sheet?.original ?? null,
        'reskin-pose-image': protPoseBlob,
        'reskin-assembly-guide': useFreeGuide ? protAiGuideBlob : protTplGuideBlob,
        'reskin-style-anchor': styleAnchorBlob,
        ...(input.weaponReference ? { 'reskin-part-reference': input.weaponReference } : {}),
      };
    }

    if (input.includePreviousOutputs && sheet?.current) {
      previousOutputBySlot[slotKey] = sheet.current;
    }
  }

  const weaponSlotCount = Math.max(1, activeWaveWeapons.length);
  for (let offset = 0; offset < weaponSlotCount; offset += 1) {
    bySlotRole[`weapon:${offset}`] = {
      'reskin-assembly-guide': protTplGuideBlob,
    };
  }

  return {
    byRole: {
      'reskin-design-sheet': input.designSheet ?? null,
      'reskin-target-character': input.characterReference ?? null,
      'reskin-target-weapon': input.weaponReference ?? null,
      'reskin-target-companion': firstCompBlob,
      'reskin-style-anchor': input.characterReference ?? null,
    },
    bySlotRole,
    ...(input.includePreviousOutputs && Object.keys(previousOutputBySlot).length > 0 ? { previousOutputBySlot } : {}),
  };
}

/**
 * Pure per-slot VLM review image router for Step 4 (`repaintReviewImages`),
 * binding companion/phantom repaint sheet slots (`'repaint:sheet:<idx>'`) strictly to that companion track's
 * `poseImage` from `poseTracks` (NEVER the protagonist's `poseImage`).
 */
export function buildRepaintReviewImages(input: {
  items: readonly ReskinPromptPreviewItem[];
  parts?: ReadonlyArray<{ regionName: string; trackEntityId?: string; trackKind?: string }> | null;
  poseTracks?: ReadonlyArray<PoseTrackReviewInput> | null;
  poseImage?: Blob | null;
  poseTemplate?: Blob | null;
  poseAiGuide?: Blob | null;
  designSheet?: Blob | null;
  characterReference?: Blob | null;
  weaponReference?: Blob | null;
  companionReferences?: Readonly<Record<string, Blob | null | undefined>> | null;
  partReference?: Blob | null;
}): ReskinReviewImageSlots {
  const firstCompBlob = input.companionReferences
    ? Object.values(input.companionReferences).find((b): b is Blob => Boolean(b)) ?? null
    : null;
  const protTrack = input.poseTracks?.find((t) => t.kind === 'protagonist' || !t.entityId) ?? null;
  const protPoseBlob = input.poseImage ?? protTrack?.poseImage ?? null;
  const protAiGuideBlob = input.poseAiGuide ?? protTrack?.poseAiGuide ?? input.poseTemplate ?? protTrack?.poseTemplate ?? null;
  const protTplGuideBlob = input.poseTemplate ?? protTrack?.poseTemplate ?? input.poseAiGuide ?? protTrack?.poseAiGuide ?? null;

  const partTrackByRegion = new Map<string, { trackEntityId?: string; trackKind?: string }>();
  for (const p of input.parts ?? []) {
    if (p.trackEntityId || p.trackKind) {
      partTrackByRegion.set(p.regionName, { trackEntityId: p.trackEntityId, trackKind: p.trackKind });
    }
  }

  const bySlotRole: Record<string, Partial<Record<ReskinReferenceRole, Blob | null | undefined>>> = {};
  for (const item of input.items) {
    const slotKey = item.slotKey ?? item.id;
    let entityId: string | null = item.trackEntityId ?? null;
    let preferredKind: string | null = item.trackRole === 'phantom-completion' ? 'phantom_avatar' : null;
    if (!entityId && item.regions?.length) {
      for (const rName of item.regions) {
        const meta = partTrackByRegion.get(rName) ?? partTrackByRegion.get(rName.replace(/__LR_(?:L|R)$/u, ''));
        if (meta?.trackEntityId) {
          entityId = meta.trackEntityId;
          preferredKind ??= meta.trackKind ?? null;
          break;
        }
      }
    }
    const isCompanionItem = Boolean(
      entityId
      || item.trackRole === 'phantom-completion'
      || item.trackRole === 'companion-sheet',
    );
    if (isCompanionItem) {
      const compTrack = findCompanionPoseTrack(input.poseTracks, entityId, preferredKind);
      const compPoseBlob = compTrack?.poseImage ?? compTrack?.poseTemplate ?? compTrack?.poseAiGuide ?? null;
      const compGuideBlob = compTrack?.poseAiGuide ?? compTrack?.poseTemplate ?? null;
      const compRefBlob = (entityId ? input.companionReferences?.[entityId] : null) ?? firstCompBlob;
      bySlotRole[slotKey] = {
        'reskin-pose-image': compPoseBlob,
        'reskin-assembly-guide': compGuideBlob,
        ...(compRefBlob ? { 'reskin-target-companion': compRefBlob } : {}),
      };
    } else {
      bySlotRole[slotKey] = {
        'reskin-pose-image': protPoseBlob,
        'reskin-assembly-guide': item.outputKind === 'reskin-weapon' ? protTplGuideBlob : protAiGuideBlob,
      };
    }
  }

  return {
    byRole: {
      'reskin-design-sheet': input.designSheet ?? null,
      'reskin-target-character': input.characterReference ?? null,
      'reskin-target-weapon': input.weaponReference ?? null,
      'reskin-target-companion': firstCompBlob,
      'reskin-style-anchor': input.characterReference ?? null,
      'reskin-part-reference': input.partReference ?? null,
    },
    ...(Object.keys(bySlotRole).length > 0 ? { bySlotRole } : {}),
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
