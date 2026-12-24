// Pure style-lock preset registry & original-character style-anchor rules for one-click reskin.
// Shared across workflow-generation, promptPreview, runner, VLM prompt review, and workbench UI
// with zero DOM or Node-only dependencies.

import type { RgbaImage } from './contracts.ts';
import { createImage, parseHexColor } from './image.ts';
import { resizeRgba } from './resample.ts';

export type ReskinStylePresetId = 'dark-comic-chibi-4h' | 'none' | 'custom';

export const DEFAULT_UI_STYLE_PRESET_ID: ReskinStylePresetId = 'dark-comic-chibi-4h';
export const MAX_RESKIN_STYLE_PROMPT_LENGTH = 1200;
export const STYLE_ANCHOR_CANVAS_SIZE = 768;
const STYLE_ANCHOR_PADDING = 24;
const STYLE_ANCHOR_PAPER_HEX = '#efede8';

export type ReskinStylePresetDefinition = {
  id: ReskinStylePresetId;
  label: string;
  shortLabel: string;
  description: string;
  characterPrompt: string;
  weaponPrompt: string;
};

/**
 * Translated directly from the game's 5-LoRA FLUX pipeline (`描边硬美式 sh1` + `哈利波特漫画风 soulmofa` +
 * `Q版手绘绘本 HIRO` + `暗黑饥荒` + `早稻国风 zaodao`) and authoritative positive/negative prompts into
 * high-signal multimodal instructions for Gemini Nano Banana / GPT-Image / Seedream.
 */
export const DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT =
  '2D手绘暗黑国风奇幻漫画游戏角色画风：采用粗黑且带手绘顿挫变化的外轮廓墨线（thick black comic outlines），发簇、毛领、衣褶与外剪影呈硬朗折角几何切面（angular shapes & sharp silhouette），内部辅以简练犀利的手绘结构墨线；采用硬边赛璐璐色块明暗（hard-edge cel shading）结合暗部高反差深黑重墨压暗色块，整体保持中低饱和度复古色调（muted colors, high contrast）。角色全身比例严格锁定约4头身（3.5～4头身）奇幻风格化Q版（适度偏大的头部配紧凑劲健躯干、宽肩与均衡四肢），面部脸型长短与下颌圆润或折角比例严格忠实于目标角色参考图自身五官特征（禁止脱离原图擅自拉长下巴或套用千篇一律的大众模板脸）。严禁纤细均匀浅线稿（严禁 thin outlines）、严禁柔和喷枪渐变过渡（严禁 soft shading）、严禁2～3头身大头短腿娃娃或写实修长比例、严禁写实摄影与3D/CGI渲染质感、严禁遮挡身体的泛光与杂乱粒子特效。';

export const DARK_COMIC_CHIBI_4H_POSE_STYLE_PROMPT =
  '2D手绘暗黑国风奇幻漫画游戏角色画风：采用粗黑且带手绘顿挫变化的外轮廓墨线（thick black comic outlines），发簇、毛领、衣褶与外剪影呈硬朗折角几何切面（angular shapes & sharp silhouette），内部辅以简练犀利的手绘结构墨线；采用硬边赛璐璐色块明暗（hard-edge cel shading）结合暗部高反差深黑重墨压暗色块，整体保持中低饱和度复古色调（muted colors, high contrast）。全身头身比例与四肢长度严格服从图1骨架或槽位落位（不擅自拉高躯干或强行改变原模板头身比，避免双层肩膀、叠人或错位）；面部脸型长短与下颌圆润或折角比例严格忠实于目标角色参考图自身五官特征（禁止脱离原图擅自拉长下巴或套用千篇一律的大众模板脸）。严禁纤细均匀浅线稿（严禁 thin outlines）、严禁柔和喷枪渐变过渡（严禁 soft shading）、严禁写实摄影与3D/CGI渲染质感、严禁遮挡身体的泛光与杂乱粒子特效。';

export const DARK_COMIC_CHIBI_4H_WEAPON_STYLE_PROMPT =
  '2D手绘暗黑国风奇幻漫画游戏器物画风：采用粗黑且带手绘顿挫变化的外轮廓墨线（thick black comic outlines），器物转折与轮廓呈硬朗折角几何切面（angular shapes & sharp silhouette），采用硬边赛璐璐色块明暗（hard-edge cel shading）结合暗部高反差深黑重墨块面，保持中低饱和度复古色调（muted colors, high contrast）。严禁纤细均匀浅线稿（严禁 thin outlines）、严禁柔和喷枪渐变过渡（严禁 soft shading）、严禁写实摄影与3D/CGI渲染质感、严禁遮挡器物本体的泛光与杂乱粒子特效。';

export const DARK_COMIC_CHIBI_4H_PART_REPAINT_STYLE_PROMPT =
  '2D手绘暗黑国风奇幻漫画游戏部件画风：采用粗黑且带手绘顿挫变化的外轮廓墨线（thick black comic outlines），折角硬朗几何切面（angular shapes & sharp silhouette），内部辅以简练犀利结构墨线；采用硬边赛璐璐色块明暗（hard-edge cel shading）结合深黑重墨压暗与中低饱和复古色调（muted colors, high contrast）。严禁纤细浅线、柔和喷枪渐变、3D/写实渲染与杂乱特效。';

export const RESKIN_STYLE_PRESETS: Readonly<Record<ReskinStylePresetId, ReskinStylePresetDefinition>> = Object.freeze({
  'dark-comic-chibi-4h': {
    id: 'dark-comic-chibi-4h',
    label: '暗黑国风硬边漫画 4头身 Q版（默认）',
    shortLabel: '暗黑国风硬边 4头身',
    description: '粗黑手绘漫画勾线 · 硬朗折角切面 · 硬边赛璐璐重墨明暗 · 中低饱和高反差 · 约4头身Q版并忠实保留原角色脸型比例（禁细线/柔滑渐变/拉长下巴）',
    characterPrompt: DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT,
    weaponPrompt: DARK_COMIC_CHIBI_4H_WEAPON_STYLE_PROMPT,
  },
  none: {
    id: 'none',
    label: '不额外锁定（仅跟随参考图）',
    shortLabel: '仅跟随参考图',
    description: '不注入额外画风与头身比硬性禁令，仅由当前参考图决定画风',
    characterPrompt: '',
    weaponPrompt: '',
  },
  custom: {
    id: 'custom',
    label: '自定义画风锁定词',
    shortLabel: '自定义画风',
    description: '使用下方自定义的画风与比例规则，自动注入换皮全流程并挂载原图笔触锚点',
    characterPrompt: '',
    weaponPrompt: '',
  },
});

export const RESKIN_STYLE_PRESET_ORDER: readonly ReskinStylePresetId[] = [
  'dark-comic-chibi-4h',
  'custom',
  'none',
] as const;

export function normalizeReskinStylePresetId(
  value: unknown,
  fallback: ReskinStylePresetId = 'none',
): ReskinStylePresetId {
  if (value === 'dark-comic-chibi-4h' || value === 'none' || value === 'custom') return value;
  return fallback;
}

/** Sanitizes a custom style lock prompt so it cannot break section markers or mutate chroma-key background hex. */
export function sanitizeReskinStylePrompt(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n/gu, '\n')
    .replace(/【(?:参考图说明|参考优先级|画风与比例锁定|补充说明与槽位约束|绘制要求|背景要求)】/gu, '')
    .replace(/统一使用均匀纯色\s*#[0-9a-f]{6}\s*背景[。.]?/giu, '')
    .replace(/Uniform solid #[0-9a-f]{6} background\.?/giu, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, MAX_RESKIN_STYLE_PROMPT_LENGTH)
    .trim();
}

export function isReskinStyleLockActive(
  stylePresetId?: ReskinStylePresetId | null,
  customStylePrompt?: string | null,
): boolean {
  const preset = normalizeReskinStylePresetId(stylePresetId, 'none');
  if (preset === 'dark-comic-chibi-4h') return true;
  if (preset === 'custom') return sanitizeReskinStylePrompt(customStylePrompt).length > 0;
  return false;
}

export function resolveReskinStylePrompt(options: {
  stylePresetId?: ReskinStylePresetId | null;
  stylePrompt?: string | null;
  outputKind?: string;
  isPartRepaint?: boolean;
  hasHeadSlot?: boolean;
}): string {
  const preset = normalizeReskinStylePresetId(options.stylePresetId, 'none');
  if (preset === 'none') return '';
  if (preset === 'dark-comic-chibi-4h') {
    if (options.outputKind === 'reskin-weapon') {
      return DARK_COMIC_CHIBI_4H_WEAPON_STYLE_PROMPT;
    }
    if (
      options.isPartRepaint
      && !options.hasHeadSlot
      && (options.outputKind === 'reskin-sheet-free' || options.outputKind === 'reskin-sheet')
    ) {
      return DARK_COMIC_CHIBI_4H_PART_REPAINT_STYLE_PROMPT;
    }
    if (
      options.outputKind === 'reskin-pose'
      || options.outputKind === 'reskin-pose-master'
      || options.outputKind === 'reskin-sheet'
      || options.outputKind === 'reskin-sheet-free'
      || options.outputKind === 'reskin-paperdoll'
      || options.outputKind === 'reskin-appendages'
    ) {
      return DARK_COMIC_CHIBI_4H_POSE_STYLE_PROMPT;
    }
    return DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT;
  }
  return sanitizeReskinStylePrompt(options.stylePrompt);
}

/**
 * Pose step rule shared by `promptPreview.ts` and `runner.ts`:
 * Disabled on the Pose step because `图2` (`reskin-design-sheet`) already carries the target face, costume, and
 * style; attaching the standalone 1:1 full-body original portrait as `图3` creates a competing 1:1 full-body
 * composition that causes image-edit models to copy the original portrait's stance, tilted crown, and boots over `图1`.
 * `shouldAttachOriginalStyleAnchorForSheet` remains active so Parts Sheet 1 still anchors thick comic outlines.
 */
export function shouldAttachOriginalStyleAnchorForPose(_options: {
  styleLockActive: boolean;
  hasAiDesign: boolean;
  hasSeparateOriginalCharacter?: boolean;
  hasExtraReference?: boolean;
}): boolean {
  return false;
}

/**
 * Deterministic rule shared by `promptPreview.ts` and `runner.ts`:
 * Attaches the composed original character image as `reskin-style-anchor` on Sheet 1 (or a full-selection Repaint
 * that otherwise has no unselected part anchor) whenever style lock is active and intermediate AI-generated
 * design/pose steps sit between the raw original character and the parts sheet.
 */
export function shouldAttachOriginalStyleAnchorForSheet(options: {
  styleLockActive: boolean;
  hasAiDesignOrPose: boolean;
  existingExtraRole?: string | null;
}): boolean {
  return Boolean(options.styleLockActive && options.hasAiDesignOrPose && !options.existingExtraRole);
}

/**
 * Composes the user's original character reference onto a clean 768×768 neutral paper canvas (`sourceKind: 'composed'`)
 * so transparent PNGs exhibit crisp thick black comic outlines without neon chroma-key fringing and the resulting PNG
 * dimensions/SHA-256 never collide with 1024×1024 or 1536×1024 step canvases.
 */
export function composeOriginalStyleAnchorImage(source: RgbaImage): RgbaImage {
  const [bgR, bgG, bgB] = parseHexColor(STYLE_ANCHOR_PAPER_HEX);
  const canvas = createImage(STYLE_ANCHOR_CANVAS_SIZE, STYLE_ANCHOR_CANVAS_SIZE, [bgR, bgG, bgB, 255]);
  const maxInner = STYLE_ANCHOR_CANVAS_SIZE - STYLE_ANCHOR_PADDING * 2;
  const scale = Math.min(maxInner / Math.max(1, source.width), maxInner / Math.max(1, source.height));
  const scaledW = Math.max(1, Math.min(maxInner, Math.round(source.width * scale)));
  const scaledH = Math.max(1, Math.min(maxInner, Math.round(source.height * scale)));
  const scaled = resizeRgba(source, scaledW, scaledH);
  const offsetX = Math.floor((STYLE_ANCHOR_CANVAS_SIZE - scaledW) / 2);
  const offsetY = Math.floor((STYLE_ANCHOR_CANVAS_SIZE - scaledH) / 2);

  for (let y = 0; y < scaledH; y += 1) {
    const dstY = offsetY + y;
    for (let x = 0; x < scaledW; x += 1) {
      const dstX = offsetX + x;
      const srcIdx = (y * scaledW + x) * 4;
      const dstIdx = (dstY * STYLE_ANCHOR_CANVAS_SIZE + dstX) * 4;
      const a = scaled.rgba[srcIdx + 3];
      if (a <= 0) continue;
      if (a >= 255) {
        canvas.rgba[dstIdx] = scaled.rgba[srcIdx];
        canvas.rgba[dstIdx + 1] = scaled.rgba[srcIdx + 1];
        canvas.rgba[dstIdx + 2] = scaled.rgba[srcIdx + 2];
        canvas.rgba[dstIdx + 3] = 255;
      } else {
        const inv = 255 - a;
        canvas.rgba[dstIdx] = Math.round((scaled.rgba[srcIdx] * a + bgR * inv) / 255);
        canvas.rgba[dstIdx + 1] = Math.round((scaled.rgba[srcIdx + 1] * a + bgG * inv) / 255);
        canvas.rgba[dstIdx + 2] = Math.round((scaled.rgba[srcIdx + 2] * a + bgB * inv) / 255);
        canvas.rgba[dstIdx + 3] = 255;
      }
    }
  }
  return canvas;
}
