// Template-driven Multi-View Original Part Clustering & Reference Frame Planner.
// Analyzes a template's original character parts and all Spine animations purely deterministically (0 AI calls):
//   1. Isolates the protagonist's core skeleton slots (filtering out effects, mounts, weapons, and detached summon/dragon subtrees);
//   2. Measures per-frame visibility & upright posture quality (ranking upright idle/style/win/run/skill ahead of knocked-down hitfall/hitlie frames);
//   3. Excludes detached flying props from the protagonist camera bounding box so the character stays large & centered;
//   4. Clusters all active character parts via greedy set cover into Primary + Secondary View Groups (`front` / `back` / `side_*`)
//      plus `local_variant` sparse swaps (e.g. expressions, single-hand swaps);
//   5. Builds deterministic cross-view `structureFamily` links (same Spine switch slot + shared stem across view prefixes)
//      so omit/trim/absorption changes in `slotAlignment` cascade cleanly across front/side/back views;
//   6. Renders labeled multi-view contact strips (`V1..VN`) for VLM calibration and multi-panel pose guides (`1536x1024`) for 1-shot multi-view pose generation.
// Pure TS module: zero DOM or bare npm dependencies so Node 24 tests run it directly.

import type {
  StaticTemplate,
  TemplateFacing,
  TemplatePartView,
  TemplateRigProfile,
  TemplateViewGroup,
} from '../../template-index/staticTemplateContracts.ts';
import { refString, type SkelDoc } from '../skel/codec.ts';
import { createSkeletonEvaluator, skelAnimationDuration, type EvaluatedPoseSnapshot } from '../skel/evaluator.ts';
import { evaluateSampledPose, resolveAnimationSampleTime } from '../skel/sampleTime.ts';
import { classifyParts, idleAnimationOf, idleReferenceTimeOf } from './classify.ts';
import type { RgbaImage, SheetSlot } from './contracts.ts';
import { createImage, parseHexColor, readRect } from './image.ts';
import { buildTemplateRigProfile } from './rigProfiler.ts';
import { resizeRgba } from './resample.ts';
import { drawSlotLabel, LABEL_BAND_PX } from './slotLabels.ts';
import {
  analyzeTemplateVisibility,
  computeVisibleSlotsViewport,
  evaluatePoseFrameVisibility,
  type CanonicalTrackViewport,
  type TemplateVisibilityReport,
} from './trackViewport.ts';
import { attachmentPath } from './weaponSkeleton.ts';

const RAD_TO_DEG = 180 / Math.PI;

/** Animations where the character is knocked down, airborne tumbling, dead, or stunned — never chosen as a primary view reference if any upright frame exists. */
const KNOCKDOWN_ANIM_RE = /(?:hitfall|hitfly|hitlie|hit_?down|hit_?up|dizzy|stun|dead|die|death|knock|lying|fall|faint|siwang|xuanyun)/iu;
const LIGHT_HIT_ANIM_RE = /^(?:hit\d*|shouji\d*|hurt\d*|beiji\d*)$/iu;
const SUMMON_OR_COMPANION_SUBTREE_RE = /(?:^|[_/\d-])(?:long\d*|dragon|kl|kulou|skull|gujia|baigu|skeleton|yniao|niao\d+|horse|mount|zuoqi|summon|faxiang|phantom|shadow|yingzi)(?:$|[_/\d-])/iu;
const BACK_PREFIX_RE = /^(?:b|bk|back|bei|hou|00b|bm)_|_b$/iu;
const SIDE_PREFIX_RE = /^(?:c|s|ce|side|00c|cm)_|_c$/iu;
const FRONT_PREFIX_RE = /^(?:z|f|a|zm|00z|front|zheng)_/iu;
const VIEW_PREFIX_STRIP_RE = /^(?:00[zbcas]?|11z|luzhi_(?:b|c|bu)|[zbcfsa]|bk|back|bei|hou|ce|side|alt|zm|bm|cm|front|zheng)_+/iu;
const VIEW_SUFFIX_STRIP_RE = /_(?:[zbcfsa]|bk|back|alt)$/iu;

const MIN_SECONDARY_VIEW_PARTS = 5;
/** Maximum upright spine tilt (degrees from vertical) allowed for an upright view reference frame. */
const MAX_UPRIGHT_TILT_DEG = 52;
/** Maximum secondary views beyond the primary idle view (keeps multi-panel resolution crisp: at most 4 total views). */
const MAX_SECONDARY_VIEWS = 3;

export type MultiViewPanelRect = {
  viewGroupId: string;
  view: TemplatePartView;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type TemplateViewGroupAnalysis = {
  /** Ordered view groups: index 0 is always `'primary'`, followed by `'secondary_view'` groups, then optional `'local_variant'` summary group. */
  viewGroups: TemplateViewGroup[];
  /** Only `'primary'` and `'secondary_view'` groups that represent full distinct character camera views. */
  majorViewGroups: TemplateViewGroup[];
  /** Per-region view group ID (`regionName -> viewGroupId`). */
  regionToViewGroupId: Record<string, string>;
  /** Per-region semantic view (`regionName -> TemplatePartView`). */
  regionToView: Record<string, TemplatePartView>;
  /** Deterministic cross-view physical structure families (`regionName -> familyId`). */
  regionToStructureFamily: Record<string, string>;
  /** Protagonist slot indices used for clean view rendering (excludes effects, mounts, weapons, and detached summons). */
  protagonistSlotIndices: number[];
  /** Visibility analysis summary reused downstream. */
  visibility: TemplateVisibilityReport;
};

function animationPostureTier(animName: string, idleAnim: string): number {
  const lower = animName.toLowerCase();
  if (animName === idleAnim || lower === 'idle' || lower === 'daiji' || lower === 'stand') return 0;
  if (KNOCKDOWN_ANIM_RE.test(lower)) return 3;
  if (LIGHT_HIT_ANIM_RE.test(lower)) return 2;
  return 1;
}

function getAnimationSwitchTimes(anim: SkelDoc['animations'][number]): number[] {
  const times = new Set<number>([0]);
  for (const sEntry of anim.slots ?? []) {
    for (const tl of sEntry.timelines ?? []) {
      if (tl.type === 0) {
        for (const frame of tl.frames ?? []) {
          const t = typeof frame.values?.[0] === 'number' ? frame.values[0] : NaN;
          if (Number.isFinite(t) && t >= 0) times.add(t);
        }
      }
    }
  }
  return [...times].sort((a, b) => a - b);
}

function getAnimationSampleTimes(anim: SkelDoc['animations'][number], sampleHz = 10): number[] {
  const dur = skelAnimationDuration(anim);
  const times = new Set<number>(getAnimationSwitchTimes(anim));
  if (dur > 0) {
    const steps = Math.max(1, Math.ceil(dur * sampleHz));
    for (let i = 0; i <= steps; i += 1) {
      times.add(Math.min(dur, i / sampleHz));
    }
  }
  return [...times].sort((a, b) => a - b);
}

/** Checks how upright the protagonist's torso/head spine axis is at `pose` (0 deg = perfectly upright, 90 deg = lying flat). */
function computeSpineTiltFromVerticalDeg(pose: EvaluatedPoseSnapshot, rigProfile: TemplateRigProfile): number | null {
  const cb = rigProfile.coreBones;
  const topIdx = cb.head ?? cb.neck ?? cb.chest;
  const botIdx = cb.pelvis ?? cb.torso;
  if (topIdx === undefined || botIdx === undefined || topIdx === botIdx) return null;
  const top = pose.bones[topIdx];
  const bot = pose.bones[botIdx];
  if (!top || !bot || !Number.isFinite(top.worldX) || !Number.isFinite(bot.worldX)) return null;
  const dx = top.worldX - bot.worldX;
  const dy = top.worldY - bot.worldY;
  const len = Math.hypot(dx, dy);
  if (len < 4) return null;
  // Spine Y-up: upright means dy > 0, dx ~ 0. Angle from +Y axis:
  return Math.abs(Math.atan2(Math.abs(dx), dy) * RAD_TO_DEG);
}

/** Collects the set of bone indices belonging to the protagonist's connected core skeleton (excluding detached mount/summon subtrees). */
function collectProtagonistCoreBoneSet(doc: SkelDoc, rigProfile: TemplateRigProfile): Set<number> {
  const coreIndices = Object.entries(rigProfile.coreBones)
    .filter(([k, v]) => k !== 'mountRoot' && k !== 'saAnchors' && typeof v === 'number' && v >= 0 && v < doc.bones.length)
    .map(([, v]) => v as number);
  const coreSet = new Set<number>(coreIndices);

  // Include descendants of pelvis/torso/chest/neck/head/limbs (skipping obvious summon/dragon/mount subtrees).
  const isSummonBone = (boneIdx: number): boolean => {
    let cur = boneIdx;
    let guard = 0;
    while (cur >= 0 && cur < doc.bones.length && guard < 32) {
      if (coreSet.has(cur)) return false;
      const name = doc.bones[cur]?.name ?? '';
      if (SUMMON_OR_COMPANION_SUBTREE_RE.test(name)) return true;
      cur = doc.bones[cur]?.parent ?? -1;
      guard += 1;
    }
    return false;
  };

  for (let i = 0; i < doc.bones.length; i += 1) {
    if (isSummonBone(i)) continue;
    let cur = i;
    let guard = 0;
    while (cur >= 0 && cur < doc.bones.length && guard < 32) {
      if (coreSet.has(cur)) {
        coreSet.add(i);
        break;
      }
      cur = doc.bones[cur]?.parent ?? -1;
      guard += 1;
    }
  }
  return coreSet;
}

/**
 * Computes a tight core-body viewport for `pose` that ignores detached flying props / far-away summons
 * (preventing the character from shrinking into a tiny corner dot during skill animations like `1502451 卢植`).
 */
export function computeProtagonistFocusedViewport(
  doc: SkelDoc,
  pose: EvaluatedPoseSnapshot,
  protagonistSlots: ReadonlySet<number>,
  rigProfile: TemplateRigProfile,
  rasterSize: number,
  padding: number,
  originals?: ReadonlyMap<string, RgbaImage | null>,
): { viewport: CanonicalTrackViewport; focusedSlots: Set<number> } {
  const cb = rigProfile.coreBones;
  const anchorBoneIndices = [
    cb.pelvis, cb.torso, cb.chest, cb.neck, cb.head,
    cb.lUpperArm, cb.lForearm, cb.lHand, cb.rUpperArm, cb.rForearm, cb.rHand,
    cb.lThigh, cb.lShin, cb.lFoot, cb.rThigh, cb.rShin, cb.rFoot,
  ].filter((idx): idx is number => typeof idx === 'number' && idx >= 0 && idx < pose.bones.length);

  if (anchorBoneIndices.length < 2) {
    const fallbackSlots = new Set<number>(protagonistSlots);
    return {
      viewport: computeVisibleSlotsViewport(doc, pose, fallbackSlots, rasterSize, padding, originals),
      focusedSlots: fallbackSlots,
    };
  }

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const idx of anchorBoneIndices) {
    const b = pose.bones[idx];
    if (!b || !Number.isFinite(b.worldX) || !Number.isFinite(b.worldY)) continue;
    if (b.worldX < minX) minX = b.worldX;
    if (b.worldX > maxX) maxX = b.worldX;
    if (b.worldY < minY) minY = b.worldY;
    if (b.worldY > maxY) maxY = b.worldY;
  }
  const coreSpan = Math.max(80, Math.hypot(maxX - minX, maxY - minY));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  // Keep slots whose bone sits within 1.45× the core skeleton span (excludes flying props thrown across the screen).
  const maxReach = coreSpan * 1.45;
  const coreBoneSet = collectProtagonistCoreBoneSet(doc, rigProfile);
  const focusedSlots = new Set<number>();

  for (const slotIdx of protagonistSlots) {
    const slot = doc.slots[slotIdx];
    if (!slot) continue;
    const bw = pose.bones[slot.bone];
    if (!bw || !Number.isFinite(bw.worldX) || !Number.isFinite(bw.worldY)) continue;
    const dist = Math.hypot(bw.worldX - cx, bw.worldY - cy);
    if (dist <= maxReach && (coreBoneSet.size === 0 || coreBoneSet.has(slot.bone) || dist <= coreSpan * 0.95)) {
      focusedSlots.add(slotIdx);
    }
  }

  const effectiveSlots = focusedSlots.size >= 3 ? focusedSlots : new Set<number>(protagonistSlots);
  return {
    viewport: computeVisibleSlotsViewport(doc, pose, effectiveSlots, rasterSize, padding, originals),
    focusedSlots: effectiveSlots,
  };
}

export const MULTI_VIEW_CANVAS_W = 1536;
export const MULTI_VIEW_CANVAS_H = 1024;
export const MULTI_VIEW_GUTTER = 24;
export const MULTI_VIEW_PANEL_H = MULTI_VIEW_CANVAS_H - MULTI_VIEW_GUTTER * 2; // 976

export function compositePanelWidthFor(panelCount: number): number {
  const count = Math.max(1, Math.min(3, panelCount));
  return Math.floor((MULTI_VIEW_CANVAS_W - MULTI_VIEW_GUTTER * (count + 1)) / count);
}

const OVERSIZED_FRAMING_APPENDAGE_RE = /(?:weiba|tail|wing|chibang|yun|fuzhi|talisman|hudiejie|piaodai|houbai|lingjian)/iu;

const CORE_FRAMING_ROLES = new Set<string>([
  'head', 'face', 'neck', 'torso', 'pelvis',
  'l_upper_arm', 'l_forearm', 'l_hand',
  'r_upper_arm', 'r_forearm', 'r_hand',
  'l_thigh', 'l_shin', 'l_foot',
  'r_thigh', 'r_shin', 'r_foot',
]);

interface CompositePanelFrameCandidate {
  focusedSlots: Set<number>;
  bodyWb: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number };
  coreWb: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number } | null;
  naturalScale: number;
  cx: number;
}

function measureCompositePanelCandidate(
  doc: SkelDoc,
  pose: EvaluatedPoseSnapshot,
  protagonistSlots: ReadonlySet<number>,
  rigProfile: TemplateRigProfile,
  panelW: number,
  panelH: number,
  originals?: ReadonlyMap<string, RgbaImage | null>,
): CompositePanelFrameCandidate {
  const { focusedSlots } = computeProtagonistFocusedViewport(
    doc,
    pose,
    protagonistSlots,
    rigProfile,
    panelH,
    48,
    originals,
  );
  // Exclude oversized tails/wings/ground-trains/floating props ONLY from camera framing bounds (not from rendering)
  // so the character's head, torso, arms, and legs stay large & centered in the portrait panel!
  const bodySlots = new Set<number>();
  const coreSlots = new Set<number>();
  for (const slotIdx of focusedSlots) {
    const slot = doc.slots[slotIdx];
    const activeAtt = pose.activeSlots.find((s) => s.slot === slotIdx)?.attachment ?? '';
    const skinSlot = doc.skins[0]?.slots.find((g) => g.slot === slotIdx);
    const matchedEntry = skinSlot?.entries.find((e) => {
      const k = refString(doc, e.key);
      const p = (e.attachment.type === 'region' || e.attachment.type === 'mesh' || e.attachment.type === 'linkedmesh')
        ? attachmentPath(doc, e.key, e.attachment)
        : null;
      return k === activeAtt || p === activeAtt;
    });
    const regionName = matchedEntry && (matchedEntry.attachment.type === 'region' || matchedEntry.attachment.type === 'mesh' || matchedEntry.attachment.type === 'linkedmesh')
      ? (attachmentPath(doc, matchedEntry.key, matchedEntry.attachment) ?? '')
      : '';
    const role = regionName ? rigProfile.partRoles[regionName] : undefined;
    if (role && CORE_FRAMING_ROLES.has(role.anatomyRole)) {
      coreSlots.add(slotIdx);
    }
    const isOversizedAppendage = Boolean(
      role && (role.anatomyRole === 'tail' || role.anatomyRole === 'wing' || role.anatomyRole === 'cape' || role.anatomyRole === 'ribbon' || role.anatomyRole === 'ornament'),
    ) || OVERSIZED_FRAMING_APPENDAGE_RE.test(regionName || slot?.name || '');
    if (!isOversizedAppendage) bodySlots.add(slotIdx);
  }
  const boundsSlots = bodySlots.size >= 4 ? bodySlots : focusedSlots;
  const bodyVp = computeVisibleSlotsViewport(doc, pose, boundsSlots, panelH, 32, originals);
  const bodyWb = bodyVp.worldBounds ?? { minX: -120, minY: 0, maxX: 120, maxY: 260, width: 240, height: 260 };
  const coreWb = coreSlots.size >= 4
    ? (computeVisibleSlotsViewport(doc, pose, coreSlots, panelH, 32, originals).worldBounds ?? null)
    : null;

  // Guard against ultra-wide sweeping hair/skirts shrinking the character down to 35% height while keeping core body inside panelW.
  const effectiveH = Math.max(bodyWb.height, coreWb?.height ?? 0);
  const coreSpanW = coreWb ? Math.max(coreWb.width * 1.42, effectiveH * 0.66) : bodyWb.width;
  const effectiveW = Math.min(bodyWb.width, Math.max(coreSpanW, Math.min(bodyWb.width, effectiveH * 0.72)));
  const safeW = Math.max(64, panelW * 0.94);
  const safeH = Math.max(64, panelH * 0.78);
  const naturalScale = Math.min(safeW / Math.max(1e-3, effectiveW), safeH / Math.max(1e-3, effectiveH));

  const bodyCx = (bodyWb.minX + bodyWb.maxX) / 2;
  const cx = coreWb
    ? ((coreWb.minX + coreWb.maxX) / 2) * 0.8 + bodyCx * 0.2
    : bodyCx;

  return { focusedSlots, bodyWb, coreWb, naturalScale, cx };
}

function finalizeCompositePanelViewport(
  cand: CompositePanelFrameCandidate,
  scale: number,
  panelH: number,
): { viewport: CanonicalTrackViewport; focusedSlots: Set<number> } {
  const wb = cand.bodyWb;
  const cy = (wb.minY + wb.maxY) / 2;
  const tx = panelH / 2 - cand.cx * scale;
  // Place the character in a balanced vertical band (feet near 82% ground line so top & bottom margins stay harmonious
  // across all panels, falling back to true vertical centering if top of head would clip above 9%).
  const groundedTy = panelH * 0.82 + wb.minY * scale;
  const topWithGround = -scale * wb.maxY + groundedTy;
  const ty = topWithGround >= panelH * 0.09 ? groundedTy : (panelH * 0.50 + cy * scale);
  const cxWorld = (panelH / 2 - tx) / scale;
  const cyPixi = (panelH / 2 - ty) / scale;
  const viewport: CanonicalTrackViewport = {
    canvasWidth: panelH,
    canvasHeight: panelH,
    padding: 32,
    scale,
    tx,
    ty,
    worldToImage: [scale, 0, 0, -scale, tx, ty],
    worldBounds: wb,
    pixiLocalBounds: {
      x: cxWorld - wb.width / 2,
      y: cyPixi - wb.height / 2,
      width: wb.width,
      height: wb.height,
      scale,
    },
  };
  return { viewport, focusedSlots: cand.focusedSlots };
}

/**
 * Computes a large, consistent core-body viewport on a square `panelH × panelH` (`976×976`) canvas whose visible
 * character fits strictly inside the center `panelW × panelH` (`480×976` for 3 panels) strip at ~65–76% height,
 * excluding giant tails/wings/ground-trains from shrinking the character's head-to-feet height!
 * Center-cropping `[panelW × panelH]` into the `1536×1024` composite guide and later padding the sliced `panelW × panelH`
 * result back to `panelH × panelH` is an EXACT mathematical identity (`scale = 1.00×`, `(dx, dy) = (0, 0)`).
 */
export function computeCompositePanelViewport(
  doc: SkelDoc,
  pose: EvaluatedPoseSnapshot,
  protagonistSlots: ReadonlySet<number>,
  rigProfile: TemplateRigProfile,
  panelW: number,
  panelH: number = MULTI_VIEW_PANEL_H,
  originals?: ReadonlyMap<string, RgbaImage | null>,
  uniformScale?: number,
): { viewport: CanonicalTrackViewport; focusedSlots: Set<number> } {
  const cand = measureCompositePanelCandidate(doc, pose, protagonistSlots, rigProfile, panelW, panelH, originals);
  const scale = uniformScale && uniformScale > 0 ? uniformScale : cand.naturalScale;
  return finalizeCompositePanelViewport(cand, scale, panelH);
}

/**
 * Computes synchronized viewports across ALL panels of a Mode A multi-view composite sheet so every panel
 * (`front`, `side_right`, `back`) shares ONE uniform world-to-pixel scale (identical head diameter & character height)
 * and aligns to a common 88% ground line!
 */
export function computeCompositePanelViewports(
  doc: SkelDoc,
  groups: readonly TemplateViewGroup[],
  protagonistSlots: ReadonlySet<number>,
  rigProfile: TemplateRigProfile,
  originals?: ReadonlyMap<string, RgbaImage | null>,
  panelH: number = MULTI_VIEW_PANEL_H,
): {
  panelW: number;
  sharedScale: number;
  byGroupId: Map<string, { viewport: CanonicalTrackViewport; focusedSlots: Set<number>; pose: EvaluatedPoseSnapshot }>;
} {
  const panelW = compositePanelWidthFor(groups.length);
  const measured: Array<{ group: TemplateViewGroup; pose: EvaluatedPoseSnapshot; cand: CompositePanelFrameCandidate }> = [];
  for (const g of groups) {
    const sampled = evaluateSampledPose(doc, {
      animation: g.animation,
      sourceTimeSeconds: g.timeSeconds,
      samplingMode: 'at_key',
    });
    const cand = measureCompositePanelCandidate(doc, sampled.pose, protagonistSlots, rigProfile, panelW, panelH, originals);
    measured.push({ group: g, pose: sampled.pose, cand });
  }
  const sharedScale = measured.length > 0
    ? Math.min(...measured.map((m) => m.cand.naturalScale))
    : 1;
  const byGroupId = new Map<string, { viewport: CanonicalTrackViewport; focusedSlots: Set<number>; pose: EvaluatedPoseSnapshot }>();
  for (const m of measured) {
    const res = finalizeCompositePanelViewport(m.cand, sharedScale, panelH);
    byGroupId.set(m.group.id, { ...res, pose: m.pose });
  }
  return { panelW, sharedScale, byGroupId };
}

/** Deterministic view label guess for a non-primary group before VLM refinement. */
function inferGroupViewFromParts(
  regions: readonly string[],
  defaultFacing: TemplateFacing,
  isPrimary: boolean,
  groupOrdinal: number,
): { id: string; view: TemplatePartView; label: string; facing: TemplateFacing | 'back' } {
  if (isPrimary) {
    const facingLabel = defaultFacing === 'left' ? '朝左' : defaultFacing === 'front' ? '正视' : '朝右';
    return { id: 'front', view: 'front', label: `正面主视角（${facingLabel}）`, facing: defaultFacing };
  }
  let backHits = 0;
  let sideHits = 0;
  for (const r of regions) {
    if (BACK_PREFIX_RE.test(r)) backHits += 1;
    else if (SIDE_PREFIX_RE.test(r)) sideHits += 1;
  }
  if (backHits > 0 && backHits >= sideHits) {
    return { id: 'back', view: 'back', label: '背面视角', facing: 'back' };
  }
  if (sideHits > 0) {
    const sideView: TemplatePartView = defaultFacing === 'left' ? 'side_left' : 'side_right';
    return {
      id: sideView,
      view: sideView,
      label: sideView === 'side_left' ? '左侧面视角' : '右侧面视角',
      facing: defaultFacing === 'left' ? 'left' : 'right',
    };
  }
  // Opaque/numeric names (e.g. `91407 蔡文姬`): keep neutral IDs until VLM assigns exact view ('side_left' / 'back' / 'side_right').
  const fallbackView: TemplatePartView = groupOrdinal === 1 ? 'back' : (defaultFacing === 'left' ? 'side_left' : 'side_right');
  return {
    id: `view_${groupOrdinal + 1}`,
    view: fallbackView,
    label: `切换视角 ${groupOrdinal + 1}`,
    facing: fallbackView === 'back' ? 'back' : (fallbackView === 'side_left' ? 'left' : 'right'),
  };
}

export function viewLabelChinese(view: TemplatePartView): string {
  switch (view) {
    case 'front': return '正面视角';
    case 'back': return '背面视角';
    case 'side_right': return '右侧面视角';
    case 'side_left': return '左侧面视角';
    case 'local_variant': return '局部状态变体';
  }
}

function normalizeStructureStem(regionName: string): string {
  const base = (regionName.split('/').at(-1) ?? regionName).toLowerCase();
  return base
    .replace(VIEW_PREFIX_STRIP_RE, '')
    .replace(VIEW_SUFFIX_STRIP_RE, '')
    .replace(/^_+|_+$/gu, '');
}

/**
 * Deterministic cross-view `structureFamily` clustering:
 * 1. Parts sharing the same Spine attachment switch slot (`slotName`) form one physical family
 *    (e.g. `z_youerduo` <-> `b_zuoerduo`, `z_shenti` <-> `b_shenti` <-> `c_shenti`);
 * 2. Parts with identical stripped anatomical stems across view prefixes (e.g. `z_zuohoubai` <-> `b_zuohoubai`)
 *    merge into the same family via Union-Find.
 */
function buildDeterministicStructureFamilies(
  activeRegions: readonly string[],
  slotToRegions: ReadonlyMap<string, ReadonlySet<string>>,
): Record<string, string> {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let cur = x;
    while (cur !== r) {
      const next = parent.get(cur)!;
      parent.set(cur, r);
      cur = next;
    }
    return r;
  };
  const unite = (a: string, b: string) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) {
      if (ra < rb) parent.set(rb, ra);
      else parent.set(ra, rb);
    }
  };

  for (const r of activeRegions) parent.set(r, r);

  // Union parts sharing a Spine switch slot
  for (const [, set] of slotToRegions) {
    const members = [...set].filter((r) => parent.has(r)).sort();
    for (let i = 1; i < members.length; i += 1) {
      unite(members[0], members[i]);
    }
  }

  // Union parts with matching normalized non-numeric stems across different view prefixes
  const byStem = new Map<string, string[]>();
  for (const r of activeRegions) {
    const stem = normalizeStructureStem(r);
    if (!stem || /^\d+$/u.test(stem) || stem.length < 3) continue;
    const hasViewPrefix = BACK_PREFIX_RE.test(r) || SIDE_PREFIX_RE.test(r) || FRONT_PREFIX_RE.test(r);
    if (!hasViewPrefix) continue;
    const list = byStem.get(stem) ?? [];
    list.push(r);
    byStem.set(stem, list);
  }
  for (const list of byStem.values()) {
    if (list.length < 2) continue;
    list.sort();
    for (let i = 1; i < list.length; i += 1) unite(list[0], list[i]);
  }

  // Only emit `structureFamily` for multi-member families (size >= 2) so singletons stay clean
  const familyMembers = new Map<string, string[]>();
  for (const r of activeRegions) {
    const root = find(r);
    const list = familyMembers.get(root) ?? [];
    list.push(r);
    familyMembers.set(root, list);
  }

  const out: Record<string, string> = {};
  for (const [root, members] of familyMembers) {
    if (members.length < 2) continue;
    const stem = normalizeStructureStem(root) || root;
    const famId = `fam:${stem}`;
    for (const m of members) out[m] = famId;
  }
  return out;
}

/**
 * Pure deterministic template view-group analyzer:
 * Groups all active protagonist character parts into `primary` + `secondary_view` camera views
 * plus `local_variant` swaps, without relying on filename conventions.
 */
export function analyzeTemplateViewGroups(input: {
  template: StaticTemplate;
  doc: SkelDoc;
  originals?: ReadonlyMap<string, RgbaImage | null>;
  rigProfile?: TemplateRigProfile;
  companionRegions?: ReadonlySet<string>;
  sampleHz?: number;
}): TemplateViewGroupAnalysis {
  const { template, doc, originals } = input;
  const rigProfile = input.rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const idleAnim = rigProfile.idleAnimation || idleAnimationOf(template);
  const idleRefTime = rigProfile.idleReferenceTime ?? idleReferenceTimeOf(template);
  const sampleHz = input.sampleHz ?? 10;

  const classified = classifyParts(template);
  const companionSet = input.companionRegions ?? new Set<string>();
  const charRegions = new Set<string>(
    classified
      .filter((p) => p.lane === 'character' && !companionSet.has(p.regionName))
      .map((p) => p.regionName)
      .filter((r) => {
        const role = rigProfile.partRoles[r];
        if (role?.isUnused || role?.multiplyShadow) return false;
        if (role?.kind === 'mount' || role?.kind === 'effect' || role?.kind === 'weapon') return false;
        // Exclude obvious detached dragon/summon parts if misclassified into character lane (e.g. `800` `F_long2_*`).
        if (SUMMON_OR_COMPANION_SUBTREE_RE.test(r)) return false;
        return true;
      }),
  );

  // Map character regions to Spine slots & filter out slots attached to detached summon/mount bones
  const coreBoneSet = collectProtagonistCoreBoneSet(doc, rigProfile);
  const protagonistSlotSet = new Set<number>();
  const slotToRegions = new Map<string, Set<string>>();
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      const slotObj = doc.slots[group.slot];
      const slotName = slotObj?.name ?? `slot_${group.slot}`;
      const boneName = slotObj && slotObj.bone >= 0 ? (doc.bones[slotObj.bone]?.name ?? '') : '';
      if (SUMMON_OR_COMPANION_SUBTREE_RE.test(slotName) || SUMMON_OR_COMPANION_SUBTREE_RE.test(boneName)) continue;
      for (const entry of group.entries) {
        const rName = attachmentPath(doc, entry.key, entry.attachment);
        if (!rName || !charRegions.has(rName)) continue;
        protagonistSlotSet.add(group.slot);
        const set = slotToRegions.get(slotName) ?? new Set<string>();
        set.add(rName);
        slotToRegions.set(slotName, set);
      }
    }
  }

  const protagonistSlotIndices = [...protagonistSlotSet].sort((a, b) => a - b);
  const visibility = analyzeTemplateVisibility(template, doc, originals, {
    sampleHz,
    visibleSlots: protagonistSlotIndices,
    idleAnimation: idleAnim,
    idleReferenceTime: idleRefTime,
  });

  const activeRegions = [...charRegions]
    .filter((r) => {
      const tier = visibility.regions[r]?.tier;
      return tier === 'visible_resident' || tier === 'visible_intermittent';
    })
    .sort();

  const structureFamilies = buildDeterministicStructureFamilies(activeRegions, slotToRegions);

  // Identify animations worth scanning (idle + every animation revealing at least one non-idle region)
  const idleVisibleSet = new Set<string>(
    activeRegions.filter((r) => (visibility.regions[r]?.idleVisibility ?? 0) > 0.02),
  );
  const nonIdleRegions = activeRegions.filter((r) => !idleVisibleSet.has(r));

  // Fast path: 100% single-view template (no non-idle active character parts at all!)
  if (nonIdleRegions.length === 0) {
    const primaryMeta = inferGroupViewFromParts(activeRegions, rigProfile.facing, true, 0);
    const primaryGroup: TemplateViewGroup = {
      ...primaryMeta,
      animation: idleAnim,
      timeSeconds: idleRefTime,
      role: 'primary',
      coveredRegions: activeRegions,
      newlyCoveredCount: activeRegions.length,
      avgVisibility: 1,
      source: 'auto-cooccurrence',
    };
    const regionToViewGroupId: Record<string, string> = {};
    const regionToView: Record<string, TemplatePartView> = {};
    for (const r of activeRegions) {
      regionToViewGroupId[r] = primaryGroup.id;
      regionToView[r] = primaryGroup.view;
    }
    return {
      viewGroups: [primaryGroup],
      majorViewGroups: [primaryGroup],
      regionToViewGroupId,
      regionToView,
      regionToStructureFamily: structureFamilies,
      protagonistSlotIndices,
      visibility,
    };
  }

  const animsToScan = new Set<string>([idleAnim]);
  for (const r of nonIdleRegions) {
    for (const a of visibility.regions[r]?.activeAnimations ?? []) animsToScan.add(a);
  }

  type FrameCandidate = {
    anim: string;
    timeSeconds: number;
    postureTier: number;
    upright: boolean;
    tiltDeg: number;
    visMap: Map<string, number>;
    visibleList: string[];
  };

  const evaluator = createSkeletonEvaluator(doc);
  const candidates: FrameCandidate[] = [];

  for (const anim of doc.animations) {
    const animName = anim.name;
    if (!animName || !animsToScan.has(animName)) continue;
    const dur = skelAnimationDuration(anim);
    const sw = getAnimationSwitchTimes(anim);
    const sampleTimes = getAnimationSampleTimes(anim, sampleHz);
    const baseTier = animationPostureTier(animName, idleAnim);

    for (const rawT of sampleTimes) {
      const resolved = resolveAnimationSampleTime(
        { animation: animName, sourceTimeSeconds: rawT, samplingMode: 'at_key' },
        { durationSeconds: dur, switchTimes: sw },
      );
      evaluator.setToSetupPose();
      if (resolved.applyAnimation) evaluator.applyAnimation(animName, resolved.effectiveTimeSeconds, false);
      const pose = evaluator.snapshot();
      const tiltDeg = computeSpineTiltFromVerticalDeg(pose, rigProfile) ?? 0;
      const upright = baseTier < 3 && tiltDeg <= MAX_UPRIGHT_TILT_DEG;
      const effectiveTier = upright ? baseTier : Math.max(baseTier, 3);

      const { viewport, focusedSlots } = computeProtagonistFocusedViewport(
        doc,
        pose,
        protagonistSlotSet,
        rigProfile,
        200,
        10,
        originals,
      );
      const fv = evaluatePoseFrameVisibility(doc, pose, originals, {
        viewport,
        visibleSlots: focusedSlots,
      });

      const visMap = new Map<string, number>();
      for (const r of activeRegions) {
        const st = fv.regions.get(r);
        if (st && st.visibleRatio > 0.04) visMap.set(r, st.visibleRatio);
      }
      if (visMap.size === 0) continue;

      candidates.push({
        anim: animName,
        timeSeconds: Math.round(resolved.effectiveTimeSeconds * 1000) / 1000,
        postureTier: effectiveTier,
        upright,
        tiltDeg,
        visMap,
        visibleList: [...visMap.keys()].sort(),
      });
    }
  }

  // Helper: score best candidate from `pool` covering `remaining`
  const pickBestFrame = (
    pool: readonly FrameCandidate[],
    remaining: ReadonlySet<string>,
    minVis: number,
  ): { cand: FrameCandidate; covered: string[]; visSum: number } | null => {
    let best: { cand: FrameCandidate; covered: string[]; visSum: number; score: number } | null = null;
    for (const cand of pool) {
      const covered: string[] = [];
      let visSum = 0;
      for (const r of remaining) {
        const v = cand.visMap.get(r) ?? 0;
        if (v >= minVis) {
          covered.push(r);
          visSum += v;
        }
      }
      if (!covered.length) continue;
      // Strongly prefer upright non-knockdown frames and high part coverage + visibility
      const tierPenalty = cand.postureTier === 0 ? 0 : cand.postureTier === 1 ? 0.2 : cand.postureTier === 2 ? 2.5 : 15;
      const tiltPenalty = Math.min(2, cand.tiltDeg / 45);
      const score = covered.length * 10 + (visSum / covered.length) * 3 - tierPenalty - tiltPenalty;
      if (!best || score > best.score) {
        best = { cand, covered, visSum, score };
      }
    }
    return best ? { cand: best.cand, covered: best.covered, visSum: best.visSum } : null;
  };

  const remaining = new Set<string>(activeRegions);

  // Step 1: Primary front/idle group
  const idlePool = candidates.filter((c) => c.anim === idleAnim);
  const firstPick = pickBestFrame(idlePool.length ? idlePool : candidates, remaining, 0.05);
  const primaryCovered = new Set<string>(firstPick?.covered ?? [...idleVisibleSet]);
  // Also keep regions that are idle-mounted on core bones (even if momentarily occluded in idle frame, e.g. `z_zuodabi`, `z_youdabi`)
  for (const r of activeRegions) {
    const info = visibility.regions[r];
    if (info?.idleMounted && !BACK_PREFIX_RE.test(r) && !SIDE_PREFIX_RE.test(r)) {
      primaryCovered.add(r);
    }
  }
  for (const r of primaryCovered) remaining.delete(r);

  const primaryMeta = inferGroupViewFromParts([...primaryCovered], rigProfile.facing, true, 0);
  const primaryGroup: TemplateViewGroup = {
    ...primaryMeta,
    animation: firstPick?.cand.anim ?? idleAnim,
    timeSeconds: firstPick?.cand.timeSeconds ?? idleRefTime,
    role: 'primary',
    coveredRegions: [...primaryCovered].sort(),
    newlyCoveredCount: primaryCovered.size,
    avgVisibility: firstPick && firstPick.covered.length
      ? Math.round((firstPick.visSum / firstPick.covered.length) * 100) / 100
      : 1,
    source: 'auto-cooccurrence',
  };

  // Step 2: Secondary view groups (STRICTLY prefer upright non-knockdown frames!)
  const uprightPool = candidates.filter((c) => c.upright);
  const secondaryGroups: TemplateViewGroup[] = [];
  const usedIds = new Set<string>([primaryGroup.id]);

  while (remaining.size > 0 && secondaryGroups.length < MAX_SECONDARY_VIEWS) {
    const pick = pickBestFrame(uprightPool.length ? uprightPool : candidates, remaining, 0.12)
      ?? pickBestFrame(uprightPool.length ? uprightPool : candidates, remaining, 0.05);
    if (!pick) break;

    if (pick.covered.length < MIN_SECONDARY_VIEW_PARTS) break;

    // Also pull in any remaining same-view-prefix siblings mounted in this exact frame (even if partially occluded at this instant)
    const groupSet = new Set<string>(pick.covered);
    const hasBack = pick.covered.some((r) => BACK_PREFIX_RE.test(r));
    const hasSide = pick.covered.some((r) => SIDE_PREFIX_RE.test(r));
    for (const r of remaining) {
      if (groupSet.has(r)) continue;
      if ((pick.cand.visMap.get(r) ?? 0) >= 0.04) {
        groupSet.add(r);
      } else if (hasBack && !hasSide && BACK_PREFIX_RE.test(r)) {
        // Check if this back region peaks in the same animation
        const pf = visibility.regions[r]?.peakFrame;
        if (pf && pf.animation === pick.cand.anim) groupSet.add(r);
      } else if (hasSide && !hasBack && SIDE_PREFIX_RE.test(r)) {
        const pf = visibility.regions[r]?.peakFrame;
        if (pf && pf.animation === pick.cand.anim) groupSet.add(r);
      }
    }

    const coveredList = [...groupSet].sort();
    for (const r of coveredList) remaining.delete(r);

    const inferred = inferGroupViewFromParts(coveredList, rigProfile.facing, false, secondaryGroups.length + 1);
    let finalId = inferred.id;
    let suffix = 2;
    while (usedIds.has(finalId)) {
      finalId = `${inferred.id}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(finalId);

    secondaryGroups.push({
      ...inferred,
      id: finalId,
      animation: pick.cand.anim,
      timeSeconds: pick.cand.timeSeconds,
      role: 'secondary_view',
      coveredRegions: coveredList,
      newlyCoveredCount: coveredList.length,
      avgVisibility: Math.round((pick.visSum / Math.max(1, pick.covered.length)) * 100) / 100,
      source: 'auto-cooccurrence',
    });
  }

  // Step 3: Remaining sparse non-idle parts -> attach to matching view group if same prefix, else `local_variant`
  const localVariants: string[] = [];
  const backGroup = secondaryGroups.find((g) => g.view === 'back');
  const sideGroup = secondaryGroups.find((g) => g.view === 'side_right' || g.view === 'side_left');
  for (const r of [...remaining].sort()) {
    const role = rigProfile.partRoles[r];
    if (role?.anatomyRole === 'face_swap') {
      localVariants.push(r);
    } else if (backGroup && BACK_PREFIX_RE.test(r)) {
      backGroup.coveredRegions.push(r);
    } else if (sideGroup && SIDE_PREFIX_RE.test(r)) {
      sideGroup.coveredRegions.push(r);
    } else if (FRONT_PREFIX_RE.test(r) && !BACK_PREFIX_RE.test(r) && !SIDE_PREFIX_RE.test(r)) {
      primaryGroup.coveredRegions.push(r);
    } else {
      localVariants.push(r);
    }
  }
  primaryGroup.coveredRegions.sort();
  for (const g of secondaryGroups) g.coveredRegions.sort();

  const viewGroups: TemplateViewGroup[] = [primaryGroup, ...secondaryGroups];
  if (localVariants.length > 0) {
    viewGroups.push({
      id: 'local_variant',
      view: 'local_variant',
      label: '局部状态变体',
      facing: rigProfile.facing,
      animation: idleAnim,
      timeSeconds: idleRefTime,
      role: 'local_variant',
      coveredRegions: localVariants.sort(),
      newlyCoveredCount: localVariants.length,
      source: 'auto-cooccurrence',
    });
  }

  const regionToViewGroupId: Record<string, string> = {};
  const regionToView: Record<string, TemplatePartView> = {};
  for (const g of viewGroups) {
    for (const r of g.coveredRegions) {
      regionToViewGroupId[r] = g.id;
      regionToView[r] = g.view;
    }
  }

  // Suppress unused variable warning for coreBoneSet if any
  void coreBoneSet;

  return {
    viewGroups,
    majorViewGroups: [primaryGroup, ...secondaryGroups],
    regionToViewGroupId,
    regionToView,
    regionToStructureFamily: structureFamilies,
    protagonistSlotIndices,
    visibility,
  };
}

/** Applies view-group metadata directly onto a `TemplateRigProfile` (preserving any existing user-calibrated overrides). */
export function attachViewGroupsToRigProfile(
  rigProfile: TemplateRigProfile,
  analysis: TemplateViewGroupAnalysis,
  options?: { overwriteCalibrated?: boolean },
): TemplateRigProfile {
  const preserveExisting = !options?.overwriteCalibrated
    && rigProfile.viewGroups
    && rigProfile.viewGroups.some((g) => g.source === 'vlm-assisted' || g.source === 'user-calibrated');
  if (preserveExisting) return rigProfile;

  const nextPartRoles: TemplateRigProfile['partRoles'] = { ...rigProfile.partRoles };
  for (const [regionName, role] of Object.entries(nextPartRoles)) {
    const viewGroupId = analysis.regionToViewGroupId[regionName];
    const view = analysis.regionToView[regionName];
    const structureFamily = analysis.regionToStructureFamily[regionName];
    if (viewGroupId || view || structureFamily) {
      let upgradedLabel = role.label;
      if (role.kind === 'head' && (role.label === 'ALT HEAD' || role.label === 'HEAD')) {
        if (view === 'side_right' || view === 'side_left') upgradedLabel = 'SIDE HEAD';
        else if (view === 'back') upgradedLabel = 'BK HEAD';
      }
      nextPartRoles[regionName] = {
        ...role,
        label: upgradedLabel,
        ...(view ? { view } : {}),
        ...(viewGroupId ? { viewGroupId } : {}),
        ...(structureFamily ? { structureFamily } : {}),
      };
    }
  }
  return {
    ...rigProfile,
    partRoles: nextPartRoles,
    viewGroups: analysis.viewGroups,
  };
}

/**
 * Renders a labeled horizontal strip (`V1`, `V2`, ...) of the template's major view groups with core-body focused framing,
 * used as visual evidence for VLM template calibration and cross-view `slot-alignment`.
 */
export function renderViewGroupContactStrip(input: {
  doc: SkelDoc;
  rigProfile: TemplateRigProfile;
  viewGroups: readonly TemplateViewGroup[];
  protagonistSlotIndices: readonly number[];
  originals: ReadonlyMap<string, RgbaImage | null>;
  cellSize?: number;
  backgroundHex?: string;
}): { image: RgbaImage; tags: Array<{ tag: string; viewGroupId: string; view: TemplatePartView; animation: string; timeSeconds: number }> } | null {
  const major = input.viewGroups.filter((g) => g.role !== 'local_variant').slice(0, 4);
  if (!major.length) return null;

  const cellSize = input.cellSize ?? 360;
  const bgHex = input.backgroundHex ?? '#787c82';
  const bg = parseHexColor(bgHex);
  const pad = 16;
  const gap = 14;
  const labelBand = LABEL_BAND_PX;
  const width = pad * 2 + major.length * cellSize + (major.length - 1) * gap;
  const height = pad * 2 + labelBand + cellSize;
  const out = createImage(width, height, [...bg, 255]);
  const protagonistSet = new Set<number>(input.protagonistSlotIndices);
  const evaluator = createSkeletonEvaluator(input.doc);
  const tags: Array<{ tag: string; viewGroupId: string; view: TemplatePartView; animation: string; timeSeconds: number }> = [];

  for (let i = 0; i < major.length; i += 1) {
    const g = major[i];
    const tag = `V${i + 1}`;
    tags.push({ tag, viewGroupId: g.id, view: g.view, animation: g.animation, timeSeconds: g.timeSeconds });

    evaluator.setToSetupPose();
    if (input.doc.animations.some((a) => a.name === g.animation)) {
      evaluator.applyAnimation(g.animation, g.timeSeconds, false);
    }
    const pose = evaluator.snapshot();
    const { viewport, focusedSlots } = computeProtagonistFocusedViewport(
      input.doc,
      pose,
      protagonistSet,
      input.rigProfile,
      cellSize,
      18,
      input.originals,
    );
    const res = evaluatePoseFrameVisibility(input.doc, pose, input.originals, {
      viewport,
      visibleSlots: focusedSlots,
      compositeColor: true,
    });
    const ci = res.compositeImage;
    const dstX = pad + i * (cellSize + gap);
    const dstY = pad + labelBand;

    if (ci) {
      for (let y = 0; y < ci.height && y < cellSize; y += 1) {
        for (let x = 0; x < ci.width && x < cellSize; x += 1) {
          const s = (y * ci.width + x) * 4;
          const a = ci.rgba[s + 3] / 255;
          if (a <= 0) continue;
          const d = ((dstY + y) * width + (dstX + x)) * 4;
          out.rgba[d] = Math.round(ci.rgba[s] * a + out.rgba[d] * (1 - a));
          out.rgba[d + 1] = Math.round(ci.rgba[s + 1] * a + out.rgba[d + 1] * (1 - a));
          out.rgba[d + 2] = Math.round(ci.rgba[s + 2] * a + out.rgba[d + 2] * (1 - a));
          out.rgba[d + 3] = 255;
        }
      }
    }

    const shortView = g.view === 'side_right' ? 'SIDE-R' : g.view === 'side_left' ? 'SIDE-L' : g.view === 'back' ? 'BACK' : 'FRONT';
    const slotRect: SheetSlot = { regionName: g.id, x: dstX, y: dstY, width: cellSize, height: cellSize };
    drawSlotLabel(out, slotRect, `${tag} ${shortView}`, bgHex, labelBand);
  }

  return { image: out, tags };
}

/**
 * Composes 2–3 grayscale/faceless per-view pose guides side-by-side onto a crisp `1536x1024` landscape canvas
 * for 1-shot multi-view pose generation (Mode A: saves tokens & enforces cross-view style consistency).
 * Returns both the composite guide image and exact panel rectangles for lossless slicing of the AI result.
 */
export function composeMultiViewPoseGuide(
  panels: readonly { viewGroupId: string; view: TemplatePartView; label: string; guide: RgbaImage }[],
  backgroundHex = '#e6e8ec',
): { image: RgbaImage; panels: MultiViewPanelRect[] } {
  const count = Math.max(1, Math.min(3, panels.length));
  const canvasW = MULTI_VIEW_CANVAS_W;
  const canvasH = MULTI_VIEW_CANVAS_H;
  const bg = parseHexColor(backgroundHex);
  const out = createImage(canvasW, canvasH, [...bg, 255]);
  const gutter = MULTI_VIEW_GUTTER;
  const panelW = compositePanelWidthFor(count);
  const panelH = MULTI_VIEW_PANEL_H;
  const rects: MultiViewPanelRect[] = [];

  for (let i = 0; i < count; i += 1) {
    const p = panels[i];
    const px = gutter + i * (panelW + gutter);
    const py = gutter;
    rects.push({
      viewGroupId: p.viewGroupId,
      view: p.view,
      label: p.label,
      x: px,
      y: py,
      width: panelW,
      height: panelH,
    });
    // When `p.guide` was rendered at `panelH × panelH` (`976×976`) with core-body framing sized for `panelW × panelH`,
    // center-crop the `[panelW × panelH]` strip 1:1 (exact inverse of `sliceMultiViewPoseResult` square padding!).
    if (p.guide.width === panelH && p.guide.height === panelH && panelW <= panelH) {
      const cropX = Math.floor((panelH - panelW) / 2);
      for (let y = 0; y < panelH; y += 1) {
        for (let x = 0; x < panelW; x += 1) {
          const s = (y * panelH + (cropX + x)) * 4;
          const a = p.guide.rgba[s + 3] / 255;
          if (a <= 0) continue;
          const d = ((py + y) * canvasW + (px + x)) * 4;
          out.rgba[d] = Math.round(p.guide.rgba[s] * a + out.rgba[d] * (1 - a));
          out.rgba[d + 1] = Math.round(p.guide.rgba[s + 1] * a + out.rgba[d + 1] * (1 - a));
          out.rgba[d + 2] = Math.round(p.guide.rgba[s + 2] * a + out.rgba[d + 2] * (1 - a));
          out.rgba[d + 3] = 255;
        }
      }
      continue;
    }
    const scale = Math.min(panelW / Math.max(1, p.guide.width), panelH / Math.max(1, p.guide.height));
    const dw = Math.max(1, Math.round(p.guide.width * scale));
    const dh = Math.max(1, Math.round(p.guide.height * scale));
    const resized = p.guide.width === dw && p.guide.height === dh ? p.guide : resizeRgba(p.guide, dw, dh);
    const ox = px + Math.floor((panelW - dw) / 2);
    const oy = py + Math.floor((panelH - dh) / 2);
    for (let y = 0; y < dh; y += 1) {
      for (let x = 0; x < dw; x += 1) {
        const s = (y * dw + x) * 4;
        const a = resized.rgba[s + 3] / 255;
        if (a <= 0) continue;
        const d = ((oy + y) * canvasW + (ox + x)) * 4;
        out.rgba[d] = Math.round(resized.rgba[s] * a + out.rgba[d] * (1 - a));
        out.rgba[d + 1] = Math.round(resized.rgba[s + 1] * a + out.rgba[d + 1] * (1 - a));
        out.rgba[d + 2] = Math.round(resized.rgba[s + 2] * a + out.rgba[d + 2] * (1 - a));
        out.rgba[d + 3] = 255;
      }
    }
  }

  return { image: out, panels: rects };
}

/**
 * Slices a generated multi-view composite pose image (at any 1K/2K/4K resolution matching the 1536x1024 aspect)
 * back into individual per-view square pose images keyed by `viewGroupId`.
 */
export function sliceMultiViewPoseResult(
  compositeResult: RgbaImage,
  panels: readonly MultiViewPanelRect[],
  planWidth = 1536,
  planHeight = 1024,
): Map<string, RgbaImage> {
  const sx = compositeResult.width / Math.max(1, planWidth);
  const sy = compositeResult.height / Math.max(1, planHeight);
  const out = new Map<string, RgbaImage>();
  for (const panel of panels) {
    const x = Math.max(0, Math.round(panel.x * sx));
    const y = Math.max(0, Math.round(panel.y * sy));
    const w = Math.max(1, Math.min(compositeResult.width - x, Math.round(panel.width * sx)));
    const h = Math.max(1, Math.min(compositeResult.height - y, Math.round(panel.height * sy)));
    const crop = readRect(compositeResult, x, y, w, h);
    // Pad horizontally onto a square canvas matching its border background so downstream `framePose` & `alignPose` preserve 1:1 square proportions!
    const side = Math.max(w, h);
    const bg: [number, number, number] = [crop.rgba[0] ?? 230, crop.rgba[1] ?? 232, crop.rgba[2] ?? 236];
    const sq = createImage(side, side, [...bg, 255]);
    const ox = Math.floor((side - w) / 2);
    const oy = Math.floor((side - h) / 2);
    for (let cy = 0; cy < h; cy += 1) {
      const srcRow = cy * w * 4;
      const dstRow = ((oy + cy) * side + ox) * 4;
      sq.rgba.set(crop.rgba.subarray(srcRow, srcRow + w * 4), dstRow);
    }
    out.set(panel.viewGroupId, sq);
  }
  return out;
}
