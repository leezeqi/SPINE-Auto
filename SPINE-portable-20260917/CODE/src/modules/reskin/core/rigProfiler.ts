// Multi-source structural & semantic rig profiler (`TemplateRigProfile`) for Spine 3.8.75 templates.
// Fuses skeleton bone topology, constrained world pose at `idleReferenceTime`, blend-mode usage,
// atlas rectangle alias analysis, morphology tokens, and optional VLM structured vision output
// so downstream reskin stages do ZERO blind regex guessing.
// Pure module: no DOM, no bare npm imports.

import type {
  StaticTemplate,
  TemplateAnatomyRole,
  TemplateCoreBones,
  TemplateFacing,
  TemplateOriginalPart,
  TemplatePartKind,
  TemplatePartRoleEntry,
  TemplatePartView,
  TemplateRigAnchors,
  TemplateRigArchetype,
  TemplateRigProfile,
  TemplateSoftChain,
  TemplateViewGroup,
  TemplateWeaponGroup,
} from '../../template-index/staticTemplateContracts.ts';
import type { SkelAttachment, SkelDoc, SkelMesh } from '../skel/codec.ts';
import {
  createSkeletonEvaluator,
  evaluateAnimationPose,
  evaluateSetupWorldTransforms,
  meshSetupPointsInBone,
  skelAnimationDuration,
  type BoneWorld,
} from '../skel/pose.ts';
import { extractMeshBoneChain } from './clothChains.ts';
import { analyzeHandTopology, buildLiveAttachmentIndex, type LiveAttachmentIndex } from './handTopology.ts';
import { labelWithPrefix, sanitizeSlotLabel, templateLabelOverrideOf } from './slotLabels.ts';
import { attachmentPath } from './weaponSkeleton.ts';

const RAD_DEG = 180 / Math.PI;

/** Optional VLM structured suggestions returned by `/api/provider/vlm-analyze` (`template-rig-calibration`). */
export type VlmRigCalibrationPatch = {
  archetype?: TemplateRigArchetype;
  facing?: TemplateFacing;
  partRoles?: Record<string, {
    kind?: TemplatePartKind;
    anatomyRole?: TemplateAnatomyRole;
    label?: string;
    view?: TemplatePartView;
    viewGroupId?: string;
    structureFamily?: string;
  }>;
  viewGroups?: Array<{
    id: string;
    view: TemplatePartView;
    facing?: TemplateFacing | 'back';
    label?: string;
    role?: 'primary' | 'secondary_view' | 'local_variant';
    dropAsCompanion?: boolean;
  }>;
  weaponRegions?: string[];
  disabledSoftChainRegions?: string[];
};

const WHOLE_WEAPON_WORDS = new Set([
  'wuqi', 'wuqibing', 'wq', 'weapon', 'dao', 'dadao', 'changdao', 'wandao', 'liandao', 'bishou', 'jiandao',
  'jian', 'sword', 'blade', 'qiang', 'changqiang', 'spear', 'lance', 'ji',
  'gong', 'gonga', 'gongjian', 'gongxia', 'gongxian', 'xian', 'bow', 'arrow', 'nu',
  'gun', 'gunzi', 'staff', 'fuchen', 'shan', 'shanzi', 'fan',
  'fazhang', 'zhang', 'dizi', 'qin', 'pipa', 'san', 'sanbing', 'jiubei',
  'chui', 'hammer', 'futou', 'axe', 'bian', 'whip', 'dun', 'dunpai', 'shield',
  'tieqiu', 'tielian', 'tiehuan', 'maobi', 'bi_wuqi',
  '武器', '刀', '大刀', '剑', '长枪', '枪', '弓', '弓箭', '箭', '弦', '棍', '拂尘', '扇', '扇子', '法杖', '锤', '斧', '盾', '鞭', '戟',
]);

/** Unambiguous weapon bone stems (excludes 2-3 letter character prefixes like `ji_ren21` on `211祝融`). */
const EXPLICIT_WEAPON_BONE_STEMS = new Set([
  'wuqi', 'wuqibing', 'wq', 'weapon', 'dao', 'dadao', 'changdao', 'wandao', 'liandao', 'bishou', 'jiandao',
  'jian', 'sword', 'blade', 'qiang', 'changqiang', 'spear', 'lance',
  'gong', 'gongjian', 'bow', 'gun', 'gunzi', 'staff', 'fuchen', 'shanzi', 'fazhang', 'dizi', 'jiubei',
  'chui', 'hammer', 'futou', 'axe', 'bian', 'whip', 'dun', 'dunpai', 'shield',
  'tieqiu', 'tielian', 'tiehuan', 'maobi', 'bi_wuqi',
  '武器', '刀', '大刀', '剑', '长枪', '枪', '弓', '弓箭', '棍', '拂尘', '扇子', '法杖', '锤', '斧', '盾', '鞭', '戟',
]);
const EXPLICIT_NON_WEAPON_PART_RE = /dai|qun|xiabai|yibai|yifu|shen|pifeng|doupeng|piaodai|yao|xiu|ku|xie|tou|fa|mao|ling|erhuan|erdai|erzhui|biao|huzi/iu;

/** Compound tokens containing `jian`/`mao`/`bi`/`ku` that are NOT weapons or pants! (Requires explicit side/back prefix or `jia`/`bang`/`mao` suffix so bare `jian` stays sword/arrow). */
const SHOULDER_COMPOUND_RE = /(?:^|[_/\d-])(?:(?:left|right|zuo|zou|you|qian|hou|bk|fr|z|y)jian(?:jia|bang|mao|\d*)|[lr]_jian\d*|jian(?:jia|bang|mao|qian|hou)\d*)$/iu;
const SKULL_OR_SUMMON_SUBTREE_RE = /(?:^|[_/\d-])(?:kl|kulou|skull|gujia|baigu|skeleton|yniao|niao\d+|召唤|骷髅)(?:$|[_/\d-])/iu;
const SKULL_OR_BONE_RE = /kulou|skull|gujia|baigu|skeleton|ghost|guihuo|guizhao/iu;
const MOUNT_WORD_RE = /(?:^|[_/\d-])(?:ma|zuoqi|horse|mount|ctm|jitou|jizui|weilin|dianbu|maan|坐骑|战马|马)(?:$|[_/\d-])|^j_z_/iu;
const PURE_CREATURE_NAME_RE = /^(?:\d+)?(?:[一二三四五六七八九十\d]+级马|战马|坐骑|白马|赤兔|乌骓|绝影|的卢|肥鸡|公鸡|野猪|巨狼|猛虎|白虎|灵兽|神兽|青龙|朱雀|玄武)$/u;
const MULTIPLY_SHADOW_RE = /(?:^|[_/\d-])(?:yingzi|yinying|shadow|diying|foot[_-]?shadow|ground[_-]?shadow)(?:$|[_/\d-])/iu;
const EFFECT_WORD_RE = /(?:^|[_/\d-])(?:tx\d*|eff\d*|fx\d*|guang\d*|fire\d*|huoyan\d*|huo|light\d*|glow\d*|smoke\d*|yanwu\d*|dilie\d*|di\d*|fulu\d*|bagua\d*|shandian\d*|baozha\d*|剑气|特效|光效|火焰|刀光)(?:$|[_/\d-])|texiao/iu;

const HEAD_BONE_RE = /(?:^|[_/\d-]|zheng|zm|bm)(?:head|tou|toutou|toubu|fatou|lian|face|cemian|頭|头)(?:$|[_/\d-])|^[zbcas](?:tou|lian|face)\d*$|^xqlian/iu;
const HEAD_EXCLUDE_COMPOUND_RE = /tou_long|long_?tou|jitou|futou|matou|shantou|quantou|shoutou|toufa|houfa|fahou|toukui|toushi|tuoshi|touguan|touding|toujing|touerhuan|toulh|fagu|zanzi|fazan|maoshi|mawei|erduo|liuhai|rongmao|toudaizi|wuguan|biaoqing|liantiao/iu;
const EXPLICIT_FACE_FEATURE_RE = /^biao\d*$|biaoqing|wuguan[g]?|yanjing|eye|mouth|(?<![a-z])zui(?:\d*|_|$)|shangzui|xiazui|meimao|face_swap/iu;
const UNAMBIGUOUS_EXPRESSION_RE = /(?:^|[_/\d-]|zm\d*|zj\d*|cm\d*|bm\d*|bq_?|xbq_?)(?:kaixing?|gaoxing|shouji|siwang|fenn[uv]|xuanyun|nanshou(?:hl)?|banbiyan|biyan|banzhengyan|zhengyan)\d*[a-z]?$/iu;
const EXPRESSION_SWAP_RE = /(?:^|[_/\d-]|zm\d*|zj\d*|cm\d*|bm\d*|bq_?|xbq_?)(?:kaixing?|gaoxing|shouji|siwang|fenn[uv]|xuanyun|nanshou(?:hl)?|banbiyan|biyan|banzhengyan|zhengyan|moren|angry|dead|happy|hit|close|halfclose|dizzy|sad)\d*[a-z]?$/iu;
const NECK_BONE_RE = /(?:^|[_/\d-])(?:neck|bozi|jing|颈|脖子)(?:$|[_/\d-])/iu;
const CHEST_BONE_RE = /(?:^|[_/\d-])(?:chest|xiong|upper[_-]?body|spine2|spine_02|spine_2|shangshen|shangsheng|胸)(?:$|[_/\d-])/iu;
const TORSO_BONE_RE = /(?:^|[_/\d-])(?:torso|spine1?|spine_01|spine_1|shenti|shengti|shenzi|shangyi|st\d*$|body|qugan|shen|腰胸|躯干|身体)(?:$|[_/\d-])|^xqshenti/iu;
const PELVIS_BONE_RE = /(?:^|[_/\d-])(?:pelvis|hip|hips|waist|kua|yao(?:dai\d*|bu\d*|feng\d*)?|yaidai\d*|root_body|center_body|胯|骨盆|腰)(?:$|[_/\d-])/iu;

const SIDE_STEM_BODY = '(?:dabi|shangbi|xiaobi|qianbi|xiabi|shou|sho|shuo|zhi|wan|huwan|bi|bijia|gebo|datui|xiaotui|xia0tui|xiaoyui|tui|ku|jiao|xie|jian|jia|pijia|xiu|xiuzi|yixiu|yi|qun|qunbai|xiabai|xiaba|yibai|daba|piaodai|dai|bu|fa|erfa|erhuan|bing|zheng|pifeng|chibang|zhua)';
const EXPLICIT_LEFT_RE = new RegExp(`(?:^|[_/\\d-])(?:zuo|zou|left)(?=[_/\\d-]|$)|(?:zuo|zou|left)${SIDE_STEM_BODY}`, 'iu');
const EXPLICIT_RIGHT_RE = new RegExp(`(?:^|[_/\\d-])(?:you|right)(?=[_/\\d-]|$)|(?:you|yuoyi|right)${SIDE_STEM_BODY}`, 'iu');
const SHORT_LEFT_RE = /(?:^|[_/\d-])l(?=[_/\d-]|$)|(?:^|[_/])z(?:dabi|shangbi|xiaobi|qianbi|xiabi|shou|sho|zhi|wan|huwan|bi|datui|xiaotui|tui|ku|jiao|xie|jian|xiu|xiuzi|qun|piaodai|bing)|(?:db|xb|dt|xt|shou|erhuan|toulh|xiuzi|zhua)z\d*$/iu;
const SHORT_RIGHT_RE = /(?:^|[_/\d-])r(?=[_/\d-]|$)|(?:^|[_/])y(?:dabi|shangbi|xiaobi|qianbi|xiabi|shou|sho|zhi|wan|huwan|bi|datui|xiaotui|tui|ku|jiao|xie|jian|xiu|xiuzi|qun|piaodai|bing)|(?:db|xb|dt|xt|shou|erhuan|toulh|xiuzi|zhua)y\d*$/iu;

const UPPER_ARM_RE = /dabi|shangbi|dazuobi|dayoubi|zoushangbi|(?:^|[_])(?:zuo|zou|you|z|y)?gebo\d*$|(?:^|[_])(?:zuo|zou|you)bi\d*$|^bi\d*$|(?:^|[_])db[zy]?\d*$|upper[_-]?arm|up[_-]?arm|arm[_-]?up/iu;
const BRACER_RE = /huwan|shoubijia|bijia|zhuwan|bracer|armguard/iu;
const FOREARM_RE = /xiaobi|qianbi|xiabi|xiaozuobi|xiaoyoubi|(?:zuo|zou|you)wan\d*$|shoubi|(?:^|[_])xb[zy]?\d*$|forearm|lower[_-]?arm|arm[_-]?low/iu;
const HAND_RE = /shouzhang|shouwan|shoukuijia|(?<!qi)shou(?:zi|q)?(?:_[a-z\d]+|[zy]?\d*)$|zuoshuo\d*$|zoushou\d*$|bushou\d*$|(?<!qi)sho\d*$|hand|wrist|fist|palm|(?<!qun)(?:zuo|zou|you)?zhi\d*$/iu;
const THIGH_RE = /datui|shangtui|liaodatui|(?:^|[_])dt[zy]?\d*$|thigh|upper[_-]?leg/iu;
const SHIN_RE = /xiaotui|xia0tui|xiaoyui|(?:^|[_])(?:zuo|you)ku\d*$|(?:^|[_])xt[zy]?\d*$|shin|calf|lower[_-]?leg/iu;
const FOOT_RE = /(?<!sanjiao)jiao[zy]?\d*$|zoujiao\d*$|xie\d*$|hqti\d*$|hxti\d*$|qqianti\d*$|foot|feet|boot|shoe|toe/iu;

function stripRigPrefix(raw: string): string {
  return raw
    .replace(/^(?:00[a-z]?|11z|sc\d+|dz\d*|nb\d+|zhen|bm|a|b|bk|back|bei|c|alt|s|z_z|z|ce)_+/iu, '')
    .replace(/^xq(?=(?:lian|shenti|shangbi|xiaobi|you|zuo))/iu, '')
    .replace(/_+[abzc]$/iu, '');
}

function tokenize(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/u)
    .filter(Boolean);
}

function stripDigits(word: string): string {
  return word.replace(/\d+$/u, '');
}

function detectSideFromStrings(names: readonly (string | null | undefined)[]): 'left' | 'right' | null {
  // Pass 1: explicit multi-letter tokens (`zuo`/`zou`/`left` vs `you`/`yuoyi`/`right`) beat single-letter prefixes like `dz_` or `z_`.
  for (const name of names) {
    if (!name) continue;
    const base = name.split('/').at(-1) ?? name;
    for (const candidate of [base, stripRigPrefix(base)]) {
      const isL = EXPLICIT_LEFT_RE.test(candidate);
      const isR = EXPLICIT_RIGHT_RE.test(candidate);
      if (isL && !isR) return 'left';
      if (isR && !isL) return 'right';
    }
  }
  // Pass 2: compact single-letter tokens (`zdabi`, `yshou`, `Z_dbZ`, `chibang_l`) after stripping character prefixes.
  for (const name of names) {
    if (!name) continue;
    const base = name.split('/').at(-1) ?? name;
    const stripped = stripRigPrefix(base);
    const isL = SHORT_LEFT_RE.test(stripped) || SHORT_LEFT_RE.test(base);
    const isR = SHORT_RIGHT_RE.test(stripped) || SHORT_RIGHT_RE.test(base);
    if (isL && !isR) return 'left';
    if (isR && !isL) return 'right';
  }
  return null;
}

function boneAncestors(doc: SkelDoc, startBone: number): number[] {
  const out: number[] = [];
  for (let at = startBone, guard = 0; at >= 0 && at < doc.bones.length && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
    out.push(at);
  }
  return out;
}

function isDescendantOf(doc: SkelDoc, bone: number, ancestor: number | undefined): boolean {
  if (ancestor === undefined || ancestor < 0 || bone < 0) return false;
  for (let at = bone, guard = 0; at >= 0 && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
    if (at === ancestor) return true;
  }
  return false;
}

type AttachmentWorldBounds = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
};

function computeAttachmentWorldBounds(
  doc: SkelDoc,
  slotIndex: number,
  attachment: SkelAttachment,
  world: readonly BoneWorld[],
): AttachmentWorldBounds | null {
  const slotBone = doc.slots[slotIndex]?.bone ?? -1;
  const bw = world[slotBone];
  if (!bw) return null;

  const xs: number[] = [];
  const ys: number[] = [];
  if (attachment.type === 'region') {
    const hw = (attachment.width * attachment.scaleX) / 2;
    const hh = (attachment.height * attachment.scaleY) / 2;
    const rad = (attachment.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const corners: Array<[number, number]> = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
    for (const [lx0, ly0] of corners) {
      const lx = attachment.x + lx0 * cos - ly0 * sin;
      const ly = attachment.y + lx0 * sin + ly0 * cos;
      xs.push(bw.a * lx + bw.b * ly + bw.worldX);
      ys.push(bw.c * lx + bw.d * ly + bw.worldY);
    }
  } else if (attachment.type === 'mesh') {
    if (!attachment.vertices.weighted) {
      const xy = attachment.vertices.xy;
      for (let i = 0; i + 1 < xy.length; i += 2) {
        xs.push(bw.a * xy[i] + bw.b * xy[i + 1] + bw.worldX);
        ys.push(bw.c * xy[i] + bw.d * xy[i + 1] + bw.worldY);
      }
    } else {
      for (const pv of attachment.vertices.perVertex) {
        let wx = 0;
        let wy = 0;
        for (const [bIdx, bx, by, w] of pv) {
          const mb = world[bIdx];
          if (!mb) continue;
          wx += (mb.a * bx + mb.b * by + mb.worldX) * w;
          wy += (mb.c * bx + mb.d * by + mb.worldY) * w;
        }
        xs.push(wx);
        ys.push(wy);
      }
    }
  } else {
    return null;
  }

  const finiteX = xs.filter(Number.isFinite);
  const finiteY = ys.filter(Number.isFinite);
  if (!finiteX.length || !finiteY.length) return null;
  const minX = Math.min(...finiteX);
  const maxX = Math.max(...finiteX);
  const minY = Math.min(...finiteY);
  const maxY = Math.max(...finiteY);
  return {
    minX,
    minY,
    maxX,
    maxY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    width: Math.max(1e-3, maxX - minX),
    height: Math.max(1e-3, maxY - minY),
  };
}

/** Picks a clean reference timestamp `t_ref` in `idleAnimation` (default 0, avoiding frame-0 hidden head/face blink if detected). */
export function selectOptimalIdleReferenceTime(doc: SkelDoc, idleAnimation: string): number {
  const anim = doc.animations.find((a) => a.name === idleAnimation);
  if (!anim) return 0;
  const dur = skelAnimationDuration(anim);
  if (dur <= 0.05) return 0;
  // Check if any face/eye/head slot hides or swaps to a blink attachment right at t = 0 and restores shortly after.
  const evaluator = createSkeletonEvaluator(doc);
  const activeCountAt = (t: number) => {
    evaluator.setToSetupPose();
    evaluator.applyAnimation(idleAnimation, t, false);
    return evaluator.snapshot().activeSlots.length;
  };
  const c0 = activeCountAt(0);
  for (const frac of [0.15, 0.25, 0.35]) {
    const t = Math.round(dur * frac * 1000) / 1000;
    if (activeCountAt(t) > c0 + 1) return t;
  }
  return 0;
}

function detectSaAnchors(doc: SkelDoc): NonNullable<TemplateCoreBones['saAnchors']> | undefined {
  let head: number | undefined;
  let center: number | undefined;
  let role: number | undefined;
  doc.bones.forEach((b, idx) => {
    const n = (b.name ?? '').toLowerCase();
    if (n === 'headposianim') head = idx;
    else if (n === 'boxcenteranim') center = idx;
    else if (n === 'roleposianim') role = idx;
  });
  return head !== undefined || center !== undefined || role !== undefined
    ? { ...(head !== undefined ? { head } : {}), ...(center !== undefined ? { center } : {}), ...(role !== undefined ? { role } : {}) }
    : undefined;
}

function isLikelyWeaponOrFxPart(part: TemplateOriginalPart, doc?: SkelDoc): boolean {
  if (!part.attachmentUses.length || part.regionName.includes('/')) return true;
  const base = part.regionName.split('/').at(-1) ?? part.regionName;
  if (EFFECT_WORD_RE.test(base) || MULTIPLY_SHADOW_RE.test(base) || SKULL_OR_SUMMON_SUBTREE_RE.test(base)) return true;
  if (SHOULDER_COMPOUND_RE.test(base)) return false;
  const ownStems = [base, ...part.attachmentUses.map((u) => u.slotName)].flatMap(tokenize).map(stripDigits);
  if (ownStems.some((s) => WHOLE_WEAPON_WORDS.has(s) && s !== 'mao')) return true;
  if (
    doc
    && !EXPLICIT_NON_WEAPON_PART_RE.test(base)
    && !HAND_RE.test(base)
    && !FOREARM_RE.test(base)
    && !UPPER_ARM_RE.test(base)
    && !HEAD_BONE_RE.test(base)
    && !FOOT_RE.test(base)
    && !SHIN_RE.test(base)
    && !THIGH_RE.test(base)
  ) {
    const boneStems = part.attachmentUses
      .map((u) => doc.bones[doc.slots[u.slotIndex]?.bone ?? -1]?.name)
      .flatMap(tokenize)
      .map(stripDigits);
    if (boneStems.some((s) => EXPLICIT_WEAPON_BONE_STEMS.has(s))) return true;
  }
  return false;
}

export function buildDominantMeshBoneMap(doc: SkelDoc, liveIndex: LiveAttachmentIndex): Map<string, number> {
  const out = new Map<string, number>();
  const defaultSkin = doc.skins[0];
  if (!defaultSkin) return out;
  for (const group of defaultSkin.slots) {
    const slotBone = doc.slots[group.slot]?.bone ?? 0;
    for (const entry of group.entries) {
      const att = entry.attachment;
      if (att.type !== 'mesh' || !att.vertices.weighted) continue;
      const rName = attachmentPath(doc, entry.key, att);
      if (!rName) continue;
      const pUse = liveIndex.primaryUseOf(rName);
      if (pUse && pUse.slotIndex !== group.slot && out.has(rName)) continue;
      let totalW = 0;
      const byBone = new Map<number, number>();
      for (const pv of att.vertices.perVertex) {
        for (const [bIdx, , , w] of pv) {
          if (w <= 1e-4 || bIdx < 0 || bIdx >= doc.bones.length) continue;
          totalW += w;
          byBone.set(bIdx, (byBone.get(bIdx) ?? 0) + w);
        }
      }
      if (totalW <= 0) continue;
      let bestBone = -1;
      let bestW = -1;
      for (const [bIdx, w] of byBone) {
        if (bIdx > 0 && w > bestW) {
          bestW = w;
          bestBone = bIdx;
        }
      }
      const slotW = byBone.get(slotBone) ?? 0;
      // Override `slotBone` when the mesh is mounted on `root` (0), has 0% weight on `slotBone` (pure slot wrapper like `ALL`/`TU`),
      // or has <15% weight on `slotBone` while a real anatomical bone holds >=35% of vertex weight!
      if (bestBone > 0 && bestBone !== slotBone && (slotBone === 0 || slotW <= 1e-4 || (slotW / totalW < 0.15 && bestW / totalW >= 0.35))) {
        out.set(rName, bestBone);
      }
    }
  }
  return out;
}

function isPureFxBlendPart(part: TemplateOriginalPart): boolean {
  if (!part.attachmentUses.length) return true;
  const hasNormalLike = part.attachmentUses.some((u) => u.blendMode === null || u.blendMode === 'normal');
  const allMultiply = part.attachmentUses.every((u) => u.blendMode === 'multiply');
  return !hasNormalLike || allMultiply;
}

function detectRiderRootsUnderMount(
  doc: SkelDoc,
  mountRoot: number | undefined,
  children: readonly number[][],
): Set<number> {
  const riderRoots = new Set<number>();
  if (mountRoot === undefined || mountRoot <= 0) return riderRoots;
  const RIDER_SEED_RE = /(?:^|[_/\d-])(?:yaodai\d*|shenti\d*|shangshen\d*|banbiyan\d*|toukui\d*|tou\d*|lian\d*|ren|rider|role)(?:$|[_/\d-])/iu;
  const stack = [...(children[mountRoot] ?? [])];
  const visited = new Set<number>([mountRoot]);
  while (stack.length) {
    const b = stack.pop()!;
    if (visited.has(b)) continue;
    visited.add(b);
    const name = doc.bones[b]?.name ?? '';
    if (MOUNT_WORD_RE.test(name)) {
      for (const c of children[b] ?? []) stack.push(c);
      continue;
    }
    const subBones: number[] = [];
    const subStack = [b];
    while (subStack.length) {
      const cur = subStack.pop()!;
      subBones.push(cur);
      for (const c of children[cur] ?? []) subStack.push(c);
    }
    const humanHits = subBones.filter((sb) => {
      const sn = doc.bones[sb]?.name ?? '';
      return !MOUNT_WORD_RE.test(sn) && RIDER_SEED_RE.test(sn);
    }).length;
    if (humanHits >= 3 && (RIDER_SEED_RE.test(name) || /^(?:f_|ren|rider)/iu.test(name))) {
      riderRoots.add(b);
      continue;
    }
    for (const c of children[b] ?? []) stack.push(c);
  }
  return riderRoots;
}

function isBoneInMountSubtree(
  doc: SkelDoc,
  bIdx: number,
  mountRoot: number | undefined,
  riderRoots: ReadonlySet<number>,
): boolean {
  if (bIdx <= 0) return false;
  if (MOUNT_WORD_RE.test(doc.bones[bIdx]?.name ?? '')) return true;
  if (mountRoot === undefined || !isDescendantOf(doc, bIdx, mountRoot)) return false;
  for (const r of riderRoots) {
    if (isDescendantOf(doc, bIdx, r)) {
      // Inside a rider mounted on the horse: only count as mount if a bone strictly inside the rider matches `MOUNT_WORD_RE`.
      for (let at = bIdx, g = 0; at >= 0 && at !== r && g <= doc.bones.length; at = doc.bones[at].parent, g += 1) {
        if (MOUNT_WORD_RE.test(doc.bones[at]?.name ?? '')) return true;
      }
      return false;
    }
  }
  return true;
}

function inferCoreBonesAndArchetype(
  template: StaticTemplate,
  doc: SkelDoc,
  world: readonly BoneWorld[],
  partBoundsByRegion: ReadonlyMap<string, AttachmentWorldBounds>,
  liveIndex: LiveAttachmentIndex,
  dominantMeshBoneByRegion: ReadonlyMap<string, number>,
): { coreBones: TemplateCoreBones; archetype: TemplateRigArchetype; riderRoots: Set<number> } {
  const coreBones: TemplateCoreBones = {};
  if (doc.bones.length > 0) coreBones.root = 0;
  const saAnchors = detectSaAnchors(doc);
  if (saAnchors) coreBones.saAnchors = saAnchors;

  const children: number[][] = Array.from({ length: doc.bones.length }, () => []);
  doc.bones.forEach((b, idx) => {
    if (b.parent >= 0 && b.parent < doc.bones.length) children[b.parent].push(idx);
  });

  // Detect mount subtree root if present (`ma`, `zuoqi`, `horse`, `mount`).
  let mountBoneCount = 0;
  for (let i = 1; i < doc.bones.length; i += 1) {
    const bName = doc.bones[i].name ?? '';
    if (MOUNT_WORD_RE.test(bName)) {
      mountBoneCount += 1;
      const pName = doc.bones[doc.bones[i].parent]?.name ?? '';
      if (coreBones.mountRoot === undefined && !MOUNT_WORD_RE.test(pName)) {
        coreBones.mountRoot = i;
      }
    }
  }
  const riderRoots = detectRiderRootsUnderMount(doc, coreBones.mountRoot, children);
  const effectiveBoneOf = (regionName: string, fallbackBone: number): number => (
    dominantMeshBoneByRegion.get(regionName) ?? fallbackBone
  );
  const isMountSubtree = (bIdx: number) => isBoneInMountSubtree(doc, bIdx, coreBones.mountRoot, riderRoots);

  // Compute vertical world Y span strictly from ACTIVE IDLE non-weapon, non-FX, non-mount character body attachments first
  // so hidden skill-only flying dragons / floating ultimates never distort the idle character's normalized `ny`!
  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  const accumulateBounds = (requireIdleActive: boolean) => {
    for (const part of template.runtimeSets[0]?.parts ?? []) {
      if (isLikelyWeaponOrFxPart(part, doc) || isPureFxBlendPart(part)) continue;
      const pUse = liveIndex.primaryUseOf(part.regionName);
      if (requireIdleActive && !pUse?.inIdle) continue;
      const slotBone = effectiveBoneOf(part.regionName, pUse?.boneIndex ?? (doc.slots[part.attachmentUses[0]?.slotIndex ?? -1]?.bone ?? 0));
      if (isMountSubtree(slotBone)) continue;
      const b = partBoundsByRegion.get(part.regionName);
      if (!b) continue;
      minY = Math.min(minY, b.minY);
      maxY = Math.max(maxY, b.maxY);
      minX = Math.min(minX, b.minX);
      maxX = Math.max(maxX, b.maxX);
    }
  };
  accumulateBounds(true);
  if (!Number.isFinite(minY)) accumulateBounds(false);
  if (!Number.isFinite(minY)) {
    for (const b of partBoundsByRegion.values()) {
      minY = Math.min(minY, b.minY);
      maxY = Math.max(maxY, b.maxY);
      minX = Math.min(minX, b.minX);
      maxX = Math.max(maxX, b.maxX);
    }
  }
  if (!Number.isFinite(minY)) {
    minY = 0;
    maxY = 200;
    minX = -100;
    maxX = 100;
  }
  const spanY = Math.max(20, maxY - minY);
  const spanX = Math.max(20, maxX - minX);
  const normY = (wy: number) => 1 - (wy - minY) / spanY; // 0 = top (head), 1 = bottom (feet)

  const isSummonSubtreeBone = (bIdx: number) => boneAncestors(doc, bIdx).some((a) => SKULL_OR_SUMMON_SUBTREE_RE.test(doc.bones[a]?.name ?? ''));
  const isHelperBone = (bIdx: number) => {
    const n = (doc.bones[bIdx]?.name ?? '').toLowerCase();
    return (
      /posianim|shadow|yingzi|effect|tx|eff|fx|target|ik|ctrl|camera/iu.test(n)
      || EFFECT_WORD_RE.test(n)
      || MULTIPLY_SHADOW_RE.test(n)
      || isSummonSubtreeBone(bIdx)
    );
  };
  const midWorldX = (minX + maxX) / 2;

  // Track which bones actually carry (or have a descendant carrying) an active idle non-FX character part.
  const activeIdleCharBones = new Set<number>();
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    if (isLikelyWeaponOrFxPart(part, doc) || isPureFxBlendPart(part)) continue;
    const pUse = liveIndex.primaryUseOf(part.regionName);
    if (!pUse?.inIdle) continue;
    const eb = effectiveBoneOf(part.regionName, pUse.boneIndex);
    if (eb > 0 && !isMountSubtree(eb) && !isHelperBone(eb)) {
      for (const anc of boneAncestors(doc, eb)) activeIdleCharBones.add(anc);
    }
  }

  // 1. Named bone matching on non-mount, non-helper bones (active-idle bones first so hidden skill clones never hijack `head`/`torso`).
  const boneScanOrder = [
    ...Array.from({ length: doc.bones.length - 1 }, (_, k) => k + 1).filter((i) => activeIdleCharBones.has(i)),
    ...Array.from({ length: doc.bones.length - 1 }, (_, k) => k + 1).filter((i) => !activeIdleCharBones.has(i)),
  ];
  for (const i of boneScanOrder) {
    if (isMountSubtree(i) || isHelperBone(i)) continue;
    const name = doc.bones[i].name ?? '';
    const ny = normY(world[i]?.worldY ?? 0);
    if (coreBones.head === undefined && HEAD_BONE_RE.test(name) && !HEAD_EXCLUDE_COMPOUND_RE.test(name) && ny < 0.55) coreBones.head = i;
    else if (coreBones.neck === undefined && NECK_BONE_RE.test(name) && ny < 0.55) coreBones.neck = i;
    else if (coreBones.chest === undefined && CHEST_BONE_RE.test(name) && ny > 0.15 && ny < 0.72) coreBones.chest = i;
    else if (coreBones.torso === undefined && TORSO_BONE_RE.test(name) && ny > 0.18 && ny < 0.78) coreBones.torso = i;
    else if (coreBones.pelvis === undefined && PELVIS_BONE_RE.test(name) && ny > 0.25 && ny < 0.85) coreBones.pelvis = i;

    const side = detectSideFromStrings([name]);
    if (side) {
      if (UPPER_ARM_RE.test(name)) coreBones[side === 'left' ? 'lUpperArm' : 'rUpperArm'] ??= i;
      else if (FOREARM_RE.test(name)) coreBones[side === 'left' ? 'lForearm' : 'rForearm'] ??= i;
      else if (HAND_RE.test(name) && ny < 0.82) coreBones[side === 'left' ? 'lHand' : 'rHand'] ??= i;
      else if (THIGH_RE.test(name)) coreBones[side === 'left' ? 'lThigh' : 'rThigh'] ??= i;
      else if (SHIN_RE.test(name)) coreBones[side === 'left' ? 'lShin' : 'rShin'] ??= i;
      else if (FOOT_RE.test(name) && ny > 0.65) coreBones[side === 'left' ? 'lFoot' : 'rFoot'] ??= i;
    }
  }

  // 2. Fallback topological + slot-name + spatial inference when bones have generic names (`bone12`..).
  //    Pass 2a assigns explicit side-named parts first (idle-active ahead of non-idle) so symmetric pairs never collide on one bone;
  //    Pass 2b assigns remaining un-sided parts without overwriting or duplicating the opposite side's bone.
  const partEntriesWithPrimary = (template.runtimeSets[0]?.parts ?? [])
    .map((part) => {
      if (!part.attachmentUses.length || isPureFxBlendPart(part)) return null;
      const primaryUse = liveIndex.primaryUseOf(part.regionName);
      const slotIdx = primaryUse?.slotIndex ?? part.attachmentUses[0].slotIndex;
      const slot = doc.slots[slotIdx];
      const effBone = effectiveBoneOf(part.regionName, slot?.bone ?? 0);
      if (!slot || effBone <= 0 || isMountSubtree(effBone) || isHelperBone(effBone)) return null;
      const base = part.regionName.split('/').at(-1) ?? part.regionName;
      if (SKULL_OR_SUMMON_SUBTREE_RE.test(base) || SKULL_OR_SUMMON_SUBTREE_RE.test(slot.name ?? '')) return null;
      const bBounds = partBoundsByRegion.get(part.regionName);
      const ny = bBounds ? normY(bBounds.cy) : normY(world[effBone]?.worldY ?? 0);
      const names = [slot.name, doc.bones[effBone]?.name, base];
      const side = detectSideFromStrings(names);
      return { part, slot, bone: effBone, slotIdx, base, bBounds, ny, names, side, inIdle: Boolean(primaryUse?.inIdle) };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  const passList = [
    ...partEntriesWithPrimary.filter((e) => e.side !== null && e.inIdle),
    ...partEntriesWithPrimary.filter((e) => e.side !== null && !e.inIdle),
    ...partEntriesWithPrimary.filter((e) => e.side === null && e.inIdle),
    ...partEntriesWithPrimary.filter((e) => e.side === null && !e.inIdle),
  ];

  for (const { slot, bone, base, bBounds, ny, names, side } of passList) {
    if (
      coreBones.head === undefined
      && ny < 0.52
      && !HEAD_EXCLUDE_COMPOUND_RE.test(base)
      && (
        HEAD_BONE_RE.test(base)
        || (HEAD_BONE_RE.test(slot.name ?? '') && !HEAD_EXCLUDE_COMPOUND_RE.test(slot.name ?? ''))
        || /^(?:daiji\d*|banbiyan\d*|f_banbiyan\d*)$/iu.test(base)
      )
    ) {
      coreBones.head = bone;
    }
    const assignLimb = (lKey: keyof TemplateCoreBones, rKey: keyof TemplateCoreBones) => {
      if (side === 'left') {
        if (coreBones[rKey] !== bone) coreBones[lKey] ??= bone;
      } else if (side === 'right') {
        if (coreBones[lKey] !== bone) coreBones[rKey] ??= bone;
      } else {
        const bx = bBounds ? bBounds.cx : (world[bone]?.worldX ?? midWorldX);
        if (coreBones[lKey] !== undefined && coreBones[lKey] !== bone && coreBones[rKey] === undefined) {
          coreBones[rKey] = bone;
        } else if (coreBones[rKey] !== undefined && coreBones[rKey] !== bone && coreBones[lKey] === undefined) {
          coreBones[lKey] = bone;
        } else if (coreBones[lKey] !== bone && coreBones[rKey] !== bone) {
          // Right-facing default anatomical convention: screen-left (< midWorldX) = anatomical right, screen-right = anatomical left.
          coreBones[bx < midWorldX ? rKey : lKey] ??= bone;
        }
      }
    };
    if (names.some((n) => n && UPPER_ARM_RE.test(stripRigPrefix(n))) && ny < 0.72) assignLimb('lUpperArm', 'rUpperArm');
    else if (names.some((n) => n && FOREARM_RE.test(stripRigPrefix(n))) && ny < 0.80) assignLimb('lForearm', 'rForearm');
    else if (names.some((n) => n && HAND_RE.test(stripRigPrefix(n))) && ny < 0.85) assignLimb('lHand', 'rHand');
    else if (names.some((n) => n && THIGH_RE.test(stripRigPrefix(n))) && ny > 0.40) assignLimb('lThigh', 'rThigh');
    else if (names.some((n) => n && SHIN_RE.test(stripRigPrefix(n))) && ny > 0.52) assignLimb('lShin', 'rShin');
    else if (names.some((n) => n && FOOT_RE.test(stripRigPrefix(n))) && ny > 0.76) assignLimb('lFoot', 'rFoot');
  }

  // 2b. SA `HeadPosiAnim` structural parent anchor: in SA rigs with opaque/expression-named head bones
  //     (`233华佗` `z_16`, `234孟获` `bq_zidle`, `6003吕玲绮` `bone5`, `230蔡瑁` `nan7_2`), `HeadPosiAnim`
  //     is parented directly to the true head hub bone when not attached to a ground/root wrapper.
  if (coreBones.head === undefined && coreBones.saAnchors?.head !== undefined) {
    const hpParent = doc.bones[coreBones.saAnchors.head]?.parent ?? -1;
    const centerParent = coreBones.saAnchors.center !== undefined ? (doc.bones[coreBones.saAnchors.center]?.parent ?? -1) : -1;
    if (
      hpParent > 0
      && hpParent !== centerParent
      && !isMountSubtree(hpParent)
      && !isHelperBone(hpParent)
      && normY(world[hpParent]?.worldY ?? 0) < 0.52
    ) {
      const limbAnchors = [
        coreBones.lUpperArm, coreBones.lForearm, coreBones.lHand,
        coreBones.rUpperArm, coreBones.rForearm, coreBones.rHand,
        coreBones.lThigh, coreBones.lShin, coreBones.lFoot,
        coreBones.rThigh, coreBones.rShin, coreBones.rFoot,
      ].filter((b): b is number => b !== undefined && b > 0);
      const hasLimbUnderHp = limbAnchors.some((b) => isDescendantOf(doc, b, hpParent));
      const hasCharPartUnderHp = (template.runtimeSets[0]?.parts ?? []).some((p) => (
        p.attachmentUses.length > 0
        && !isLikelyWeaponOrFxPart(p, doc)
        && isDescendantOf(doc, doc.slots[p.attachmentUses[0].slotIndex]?.bone ?? -1, hpParent)
      ));
      if (!hasLimbUnderHp && hasCharPartUnderHp) {
        coreBones.head = hpParent;
      }
    }
  }

  // Final head-bone fallback: highest active character attachment near top of rig (`ny < 0.45`) when non-creature,
  // promoted up from leaf hair/horn child bones (e.g. `210南蛮女卫` `42:znv5` -> `19:znv11` head hub carrying `l2`)
  // as long as the ancestor stays in the head zone and never encompasses chest/arm/shoulder/weapon branches.
  if (coreBones.head === undefined) {
    let bestBone: number | undefined;
    let bestNy = Infinity;
    const findBestTopBone = (requireIdle: boolean) => {
      for (const part of template.runtimeSets[0]?.parts ?? []) {
        if (!part.attachmentUses.length || part.regionName.includes('/') || isLikelyWeaponOrFxPart(part, doc) || isPureFxBlendPart(part)) continue;
        const pUse = liveIndex.primaryUseOf(part.regionName);
        if (requireIdle && !pUse?.inIdle) continue;
        const sIdx = pUse?.slotIndex ?? part.attachmentUses[0].slotIndex;
        const slot = doc.slots[sIdx];
        const effBone = effectiveBoneOf(part.regionName, slot?.bone ?? 0);
        if (!slot || effBone <= 0 || isMountSubtree(effBone) || isHelperBone(effBone)) continue;
        const b = partBoundsByRegion.get(part.regionName);
        if (!b) continue;
        const ny = normY(b.cy);
        if (ny < 0.45 && ny < bestNy) {
          bestNy = ny;
          bestBone = effBone;
        }
      }
    };
    findBestTopBone(true);
    if (bestBone === undefined) findBestTopBone(false);
    if (bestBone !== undefined) {
      const nonHeadSubtreeBones = new Set<number>();
      const markAncestorsNonHead = (bIdx: number | undefined) => {
        if (bIdx === undefined || bIdx <= 0) return;
        for (const anc of boneAncestors(doc, bIdx)) nonHeadSubtreeBones.add(anc);
      };
      for (const b of [
        coreBones.pelvis, coreBones.torso, coreBones.chest,
        coreBones.lUpperArm, coreBones.lForearm, coreBones.lHand,
        coreBones.rUpperArm, coreBones.rForearm, coreBones.rHand,
        coreBones.lThigh, coreBones.lShin, coreBones.lFoot,
        coreBones.rThigh, coreBones.rShin, coreBones.rFoot,
        coreBones.saAnchors?.center !== undefined ? doc.bones[coreBones.saAnchors.center]?.parent : undefined,
      ]) {
        markAncestorsNonHead(b);
      }
      doc.bones.forEach((b, idx) => {
        if (idx <= 0) return;
        const n = b.name ?? '';
        const stems = tokenize(n).map(stripDigits);
        if (
          SHOULDER_COMPOUND_RE.test(n)
          || TORSO_BONE_RE.test(n)
          || CHEST_BONE_RE.test(n)
          || PELVIS_BONE_RE.test(n)
          || stems.some((s) => EXPLICIT_WEAPON_BONE_STEMS.has(s))
        ) {
          markAncestorsNonHead(idx);
        }
      });
      for (const part of template.runtimeSets[0]?.parts ?? []) {
        if (!part.attachmentUses.length) continue;
        const base = part.regionName.split('/').at(-1) ?? part.regionName;
        for (const u of part.attachmentUses) {
          const sBone = doc.slots[u.slotIndex]?.bone ?? -1;
          if (
            SHOULDER_COMPOUND_RE.test(base)
            || SHOULDER_COMPOUND_RE.test(u.slotName)
            || isLikelyWeaponOrFxPart(part, doc)
          ) {
            markAncestorsNonHead(sBone);
          }
        }
      }

      let promoted = bestBone;
      for (let anc = doc.bones[bestBone]?.parent ?? -1, guard = 0; anc > 0 && guard < doc.bones.length; anc = doc.bones[anc]?.parent ?? -1, guard += 1) {
        if (isMountSubtree(anc) || isHelperBone(anc) || nonHeadSubtreeBones.has(anc)) break;
        if (normY(world[anc]?.worldY ?? 0) >= 0.48) break;
        const hasUpperHeadPart = (template.runtimeSets[0]?.parts ?? []).some((p) => {
          if (!p.attachmentUses.length || isLikelyWeaponOrFxPart(p, doc)) return false;
          if (!p.attachmentUses.some((u) => doc.slots[u.slotIndex]?.bone === anc)) return false;
          const pb = partBoundsByRegion.get(p.regionName);
          return pb !== undefined && normY(pb.cy) < 0.44;
        });
        if (hasUpperHeadPart) promoted = anc;
      }
      coreBones.head = promoted;
    }
  }

  // Reconcile `coreBones.head` against bones directly hosting primary head attachments (excluding hair/helmet/earring/beard),
  // promoting off child hair/helmet bones (e.g. `6019甄姬` `21:tou4` -> `6:bone4`, `6028吕布` `140:tou2` -> `44:tou`),
  // and moving off detached/inactive bones onto the safe active idle head hub (`30303周瑜棒球皮肤` `37:lian6` -> `9:tou`, `555曹操奸臣` `112:bone161` -> `7:bone4`).
  if (coreBones.head !== undefined) {
    const HEAD_ACCESSORY_RE = /toufa|houfa|fahou|binfa|liuhai|qianfa|mawei|bianzi|toukui|helmet|maozi|toushi|tuoshi|touguan|touding|erhuan|erdai|erzhui|huzi|beard|chi\d*/iu;
    const directHeadSlotBones = new Set<number>();
    const activeHeadSlotBones = new Set<number>();
    const canonTplKey = template.custom
      ? `${template.custom.code ?? ''}${template.custom.name ?? ''}`.trim() || template.templateKey
      : template.templateId;
    for (const part of template.runtimeSets[0]?.parts ?? []) {
      if (!part.attachmentUses.length || isLikelyWeaponOrFxPart(part, doc) || isPureFxBlendPart(part)) continue;
      const base = part.regionName.split('/').at(-1) ?? part.regionName;
      const pUse = liveIndex.primaryUseOf(part.regionName);
      const sIdx = pUse?.slotIndex ?? part.attachmentUses[0].slotIndex;
      const slot = doc.slots[sIdx];
      const effBone = effectiveBoneOf(part.regionName, slot?.bone ?? 0);
      if (!slot || effBone <= 0 || isMountSubtree(effBone) || isHelperBone(effBone)) continue;
      const sName = slot.name ?? '';
      const ov = !template.custom ? templateLabelOverrideOf(canonTplKey, part.regionName) : undefined;
      const isPrimaryHeadPart = (
        ov === 'HEAD'
        || (
          !HEAD_ACCESSORY_RE.test(base)
          && !HEAD_ACCESSORY_RE.test(sName)
          && !HEAD_EXCLUDE_COMPOUND_RE.test(base)
          && (
            HEAD_BONE_RE.test(base)
            || HEAD_BONE_RE.test(stripRigPrefix(base))
            || (HEAD_BONE_RE.test(sName) && !HEAD_EXCLUDE_COMPOUND_RE.test(sName))
            || (HEAD_BONE_RE.test(stripRigPrefix(sName)) && !HEAD_EXCLUDE_COMPOUND_RE.test(sName))
            || /^(?:daiji\d*|a_daiji\d*|00bu_0\d*|bu_0\d*)$/iu.test(base)
          )
        )
      );
      if (!isPrimaryHeadPart) continue;
      const pb = partBoundsByRegion.get(part.regionName);
      const ny = pb ? normY(pb.cy) : normY(world[effBone]?.worldY ?? 0);
      if (ny < 0.70) {
        directHeadSlotBones.add(effBone);
        if (pUse?.inIdle) activeHeadSlotBones.add(effBone);
      }
    }
    const limbAnchorsForHead = [
      coreBones.lUpperArm, coreBones.lForearm, coreBones.lHand,
      coreBones.rUpperArm, coreBones.rForearm, coreBones.rHand,
      coreBones.lThigh, coreBones.lShin, coreBones.lFoot,
      coreBones.rThigh, coreBones.rShin, coreBones.rFoot,
    ].filter((b): b is number => b !== undefined && b > 0);
    const isSafeHeadHub = (cand: number): boolean => (
      cand > 0
      && !isMountSubtree(cand)
      && !isHelperBone(cand)
      && normY(world[cand]?.worldY ?? 0) < 0.72
      && !limbAnchorsForHead.some((lb) => isDescendantOf(doc, lb, cand))
    );
    // Always promote to the highest safe strict ancestor directly hosting a primary head attachment
    // (e.g. `6019甄姬` `21:tou4` -> `6:bone4`, `6028吕布` `140:tou2` -> `44:tou` even when child slot `tou2` matches `HEAD_BONE_RE`).
    if (directHeadSlotBones.size > 0) {
      const ancestorCandidates = boneAncestors(doc, coreBones.head).filter(
        (anc) => anc !== coreBones.head && directHeadSlotBones.has(anc) && isSafeHeadHub(anc),
      );
      if (ancestorCandidates.length > 0) {
        coreBones.head = ancestorCandidates[ancestorCandidates.length - 1];
      } else if (activeHeadSlotBones.size > 0 && ![...activeHeadSlotBones].some((b) => isDescendantOf(doc, b, coreBones.head))) {
        // Current `coreBones.head` does NOT own any active primary head part (e.g. hijacked by detached `lian6` or skill bone `bone161`):
        // switch directly to the safest active head bone (preferring highest in world Y / shallowest ancestor).
        const safeActive = [...activeHeadSlotBones].filter(isSafeHeadHub).sort((a, b) => (
          (normY(world[a]?.worldY ?? 0) - normY(world[b]?.worldY ?? 0)) || (a - b)
        ));
        if (safeActive.length > 0) {
          coreBones.head = safeActive[0];
        }
      } else if (!directHeadSlotBones.has(coreBones.head)) {
        const hpParent = coreBones.saAnchors?.head !== undefined ? (doc.bones[coreBones.saAnchors.head]?.parent ?? -1) : -1;
        if (hpParent > 0 && directHeadSlotBones.has(hpParent) && isSafeHeadHub(hpParent)) {
          coreBones.head = hpParent;
        }
      }
    }
  }

  // Walk up from `head` to populate `neck -> chest -> torso -> pelvis` if missing, skipping ground-level root wrapper bones (`all`, `rw`, `ren`, `bone` at y≈0).
  if (coreBones.head !== undefined) {
    const rawChain = boneAncestors(doc, coreBones.head).filter((b) => b > 0 && !isHelperBone(b));
    const chain = rawChain.filter((b, idx) => {
      if (idx === 0) return true;
      const bName = doc.bones[b]?.name ?? '';
      const ny = normY(world[b]?.worldY ?? 0);
      const isGroundWrapper = /^(?:all|rw|ren|role|main|center|character)$/iu.test(bName) || ny > 0.80;
      if (isGroundWrapper && rawChain.slice(1, idx).some((higher) => normY(world[higher]?.worldY ?? 0) <= 0.78)) {
        return false;
      }
      return true;
    });
    const chainSet = new Set(chain);

    // Prefer the true anatomical hip hub (parent of `lThigh`/`rThigh` on `chain`) for `pelvis`!
    const ltp = coreBones.lThigh !== undefined ? doc.bones[coreBones.lThigh]?.parent : -1;
    const rtp = coreBones.rThigh !== undefined ? doc.bones[coreBones.rThigh]?.parent : -1;
    const pelvisIsGround = coreBones.pelvis !== undefined && !chainSet.has(coreBones.pelvis);
    if (coreBones.pelvis === undefined || pelvisIsGround) {
      if (ltp !== undefined && ltp > 0 && ltp === rtp && chainSet.has(ltp)) {
        coreBones.pelvis = ltp;
      } else if (ltp !== undefined && ltp > 0 && chainSet.has(ltp) && normY(world[ltp]?.worldY ?? 0) <= 0.80) {
        coreBones.pelvis = ltp;
      } else if (rtp !== undefined && rtp > 0 && chainSet.has(rtp) && normY(world[rtp]?.worldY ?? 0) <= 0.80) {
        coreBones.pelvis = rtp;
      } else if (chain.length >= 2) {
        coreBones.pelvis = chain[chain.length - 1];
      }
    }

    const pelvisIdxInChain = coreBones.pelvis !== undefined ? chain.indexOf(coreBones.pelvis) : -1;
    const upperSpine = pelvisIdxInChain > 0 ? chain.slice(0, pelvisIdxInChain + 1) : chain;
    const upperSet = new Set(upperSpine);

    // Prefer the shoulder hub (parent of `lUpperArm`/`rUpperArm` on `upperSpine`) for `chest`!
    if (coreBones.chest === undefined || !upperSet.has(coreBones.chest)) {
      const lap = coreBones.lUpperArm !== undefined ? doc.bones[coreBones.lUpperArm]?.parent : -1;
      const rap = coreBones.rUpperArm !== undefined ? doc.bones[coreBones.rUpperArm]?.parent : -1;
      if (lap !== undefined && lap > 0 && lap === rap && upperSet.has(lap) && lap !== coreBones.head) {
        coreBones.chest = lap;
      } else if (upperSpine.length >= 3) {
        coreBones.chest = upperSpine[1];
      }
    }
    if (coreBones.neck === undefined || !upperSet.has(coreBones.neck)) {
      const chestPos = coreBones.chest !== undefined ? upperSpine.indexOf(coreBones.chest) : -1;
      // Only assign a distinct `neck` bone when an intermediate bone strictly exists between `head` and `chest`;
      // otherwise `head` bone's own origin IS the neck/chin pivot (never drop `neck` down to mid-chest!).
      if (chestPos >= 2) coreBones.neck = upperSpine[1];
      else coreBones.neck = undefined;
    }
    if (coreBones.torso === undefined || coreBones.torso === coreBones.pelvis || !upperSet.has(coreBones.torso)) {
      if (upperSpine.length >= 3) coreBones.torso = upperSpine[upperSpine.length - 2];
      else if (upperSpine.length >= 2) coreBones.torso = upperSpine[upperSpine.length - 1];
    }
  }

  // Infer unnamed hand bones from weapon-grip child bones (`chest -> upperArm -> forearm -> hand -> wuqi*`, e.g. `210南蛮女卫`).
  const upperArmHub = coreBones.chest ?? coreBones.torso;
  if ((coreBones.lHand === undefined || coreBones.rHand === undefined) && upperArmHub !== undefined) {
    const handCandidates: Array<{ bone: number; sideHint: 'left' | 'right' | null; avgOrder: number }> = [];
    const seenHands = new Set<number>();
    doc.bones.forEach((b, idx) => {
      if (idx <= 0 || isMountSubtree(idx) || isHelperBone(idx)) return;
      const stems = tokenize(b.name).map(stripDigits);
      if (!stems.some((s) => EXPLICIT_WEAPON_BONE_STEMS.has(s))) return;
      const handBone = b.parent;
      if (
        handBone <= 0
        || seenHands.has(handBone)
        || handBone === upperArmHub
        || handBone === coreBones.pelvis
        || handBone === coreBones.head
        || isDescendantOf(doc, handBone, coreBones.head)
        || !isDescendantOf(doc, handBone, upperArmHub)
      ) {
        return;
      }
      const chainToHub = boneAncestors(doc, handBone);
      const hubPos = chainToHub.indexOf(upperArmHub);
      if (hubPos < 2 || hubPos > 4) return;
      seenHands.add(handBone);
      const armChain = chainToHub.slice(0, hubPos);
      const sideHint = detectSideFromStrings(armChain.map((a) => doc.bones[a]?.name));
      const orders: number[] = [];
      doc.slots.forEach((s, sIdx) => {
        if (armChain.includes(s.bone)) orders.push(sIdx);
      });
      const avgOrder = orders.length ? orders.reduce((acc, v) => acc + v, 0) / orders.length : 0;
      handCandidates.push({ bone: handBone, sideHint, avgOrder });
    });
    if (handCandidates.length === 2 && !handCandidates[0].sideHint && !handCandidates[1].sideHint) {
      const sorted = [...handCandidates].sort((a, b) => a.avgOrder - b.avgOrder);
      coreBones.lHand ??= sorted[0].bone;
      coreBones.rHand ??= sorted[1].bone;
    } else {
      for (const cand of handCandidates) {
        if (cand.sideHint === 'left') coreBones.lHand ??= cand.bone;
        else if (cand.sideHint === 'right') coreBones.rHand ??= cand.bone;
      }
    }
  }

  // IK constraint helpers: never treat an IK target bone (`4:y`, `5:z` on `200刀兵`/`202长枪兵`) as a shin/forearm/thigh/upperArm.
  const ikTargetsSet = new Set<number>(
    (doc.ik ?? []).map((ik) => ik.target).filter((t) => t > 0),
  );
  const ikDriverForTip = (tipBone: number) => (doc.ik ?? []).find((ik) => (
    ik.target > 0
    && ik.bones.length > 0
    && (tipBone === ik.target || isDescendantOf(doc, tipBone, ik.target))
  ));

  const isSpineAncestor = (b: number): boolean => (
    (coreBones.head !== undefined && isDescendantOf(doc, coreBones.head, b))
    || (coreBones.pelvis !== undefined && isDescendantOf(doc, coreBones.pelvis, b))
    || (coreBones.torso !== undefined && isDescendantOf(doc, coreBones.torso, b))
    || (coreBones.chest !== undefined && isDescendantOf(doc, coreBones.chest, b))
  );

  // Fill missing parent links in limb chains (`hand -> forearm -> upperArm`, `foot -> shin -> thigh`, IK-aware).
  const fillChainUp = (
    tipKey: keyof TemplateCoreBones,
    midKey: keyof TemplateCoreBones,
    topKey: keyof TemplateCoreBones,
    otherMidKey: keyof TemplateCoreBones,
    otherTopKey: keyof TemplateCoreBones,
  ) => {
    const tip = coreBones[tipKey] as number | undefined;
    const mid = coreBones[midKey] as number | undefined;
    if (tip !== undefined && mid === undefined) {
      const ik = ikDriverForTip(tip);
      if (ik) {
        const ikMid = ik.bones[ik.bones.length - 1];
        if (ikMid > 0 && !isSpineAncestor(ikMid) && ikMid !== coreBones[otherMidKey]) {
          (coreBones[midKey] as number | undefined) = ikMid;
        }
        if (ik.bones.length >= 2 && coreBones[topKey] === undefined) {
          const ikTop = ik.bones[0];
          if (ikTop > 0 && !isSpineAncestor(ikTop) && ikTop !== coreBones[otherTopKey]) {
            (coreBones[topKey] as number | undefined) = ikTop;
          }
        }
      } else {
        const p = doc.bones[tip]?.parent;
        if (p > 0 && !ikTargetsSet.has(p) && !isSpineAncestor(p) && p !== coreBones[otherMidKey]) {
          (coreBones[midKey] as number | undefined) = p;
        }
      }
    }
    const resolvedMid = coreBones[midKey] as number | undefined;
    if (resolvedMid !== undefined && coreBones[topKey] === undefined) {
      const p = doc.bones[resolvedMid]?.parent;
      if (p > 0 && !ikTargetsSet.has(p) && !isSpineAncestor(p) && p !== coreBones[otherTopKey]) {
        (coreBones[topKey] as number | undefined) = p;
      }
    }
  };
  fillChainUp('lHand', 'lForearm', 'lUpperArm', 'rForearm', 'rUpperArm');
  fillChainUp('rHand', 'rForearm', 'rUpperArm', 'lForearm', 'lUpperArm');
  fillChainUp('lFoot', 'lShin', 'lThigh', 'rShin', 'rThigh');
  fillChainUp('rFoot', 'rShin', 'rThigh', 'lShin', 'lThigh');

  // Helper: map of bones that directly carry at least one non-FX, non-mount character attachment,
  // plus IK-aware limb connectivity (`doc.ik`: e.g. `233华佗` IK left arm, `主角1`/`200刀兵` IK feet).
  const charBonesWithParts = new Set<number>();
  const weaponBonesSet = new Set<number>();
  const minPartNyByBone = new Map<number, number>();
  const maxPartNyByBone = new Map<number, number>();
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    if (!part.attachmentUses.length) continue;
    const isWepOrFx = isLikelyWeaponOrFxPart(part, doc);
    const b = partBoundsByRegion.get(part.regionName);
    const pNy = b ? normY(b.cy) : undefined;
    for (const u of part.attachmentUses) {
      const sb = doc.slots[u.slotIndex]?.bone ?? -1;
      if (sb <= 0 || isMountSubtree(sb) || isHelperBone(sb)) continue;
      if (isWepOrFx) {
        if (!EFFECT_WORD_RE.test(part.regionName) && !MULTIPLY_SHADOW_RE.test(part.regionName) && !part.regionName.includes('/')) {
          weaponBonesSet.add(sb);
        }
        continue;
      }
      charBonesWithParts.add(sb);
      if (pNy !== undefined) {
        minPartNyByBone.set(sb, Math.min(minPartNyByBone.get(sb) ?? Infinity, pNy));
        maxPartNyByBone.set(sb, Math.max(maxPartNyByBone.get(sb) ?? -Infinity, pNy));
      }
    }
  }
  doc.bones.forEach((b, idx) => {
    if (idx > 0 && tokenize(b.name).map(stripDigits).some((s) => EXPLICIT_WEAPON_BONE_STEMS.has(s))) {
      weaponBonesSet.add(idx);
    }
  });

  const isLimbConnected = (parentBone: number, childBone: number): boolean => {
    if (parentBone <= 0 || childBone <= 0 || parentBone === childBone) return false;
    if (isDescendantOf(doc, childBone, parentBone)) return true;
    return (doc.ik ?? []).some((ik) => (
      ik.bones.includes(parentBone)
      && ik.target > 0
      && (childBone === ik.target || isDescendantOf(doc, childBone, ik.target))
    ));
  };

  const ikTipChildrenForBone = (boneIdx: number): number[] => {
    const out: number[] = [];
    for (const ik of doc.ik ?? []) {
      if (!ik.bones.includes(boneIdx) || ik.target <= 0 || isMountSubtree(ik.target)) continue;
      if (charBonesWithParts.has(ik.target)) out.push(ik.target);
      for (const c of children[ik.target] ?? []) {
        if (!isMountSubtree(c) && (charBonesWithParts.has(c) || (children[c] ?? []).some((gc) => weaponBonesSet.has(gc)))) {
          out.push(c);
        }
      }
    }
    return out;
  };

  // Fill missing distal `hand` child when `forearm` is known (`502司马懿` `bone10(rForearm) -> bone12(rHand)`, `233华佗` IK target hand).
  const fillHandDown = (forearmKey: 'lForearm' | 'rForearm', handKey: 'lHand' | 'rHand') => {
    const forearm = coreBones[forearmKey];
    const otherHand = coreBones[handKey === 'lHand' ? 'rHand' : 'lHand'];
    if (forearm === undefined || coreBones[handKey] !== undefined) return;
    const directCand = (children[forearm] ?? []).find((c) => (
      !isMountSubtree(c)
      && !isHelperBone(c)
      && c !== otherHand
      && charBonesWithParts.has(c)
      && !tokenize(doc.bones[c]?.name).map(stripDigits).some((s) => EXPLICIT_WEAPON_BONE_STEMS.has(s))
    ));
    if (directCand !== undefined) {
      coreBones[handKey] = directCand;
      return;
    }
    const ikCand = ikTipChildrenForBone(forearm).find((c) => c !== otherHand);
    if (ikCand !== undefined) coreBones[handKey] = ikCand;
  };
  fillHandDown('lForearm', 'lHand');
  fillHandDown('rForearm', 'rHand');

  // Sibling arm chain discovery on the true shoulder hub (`doc.bones[knownArmRoot].parent` on spine, or `chest ?? torso`)
  // for opaque rigs where one arm was found (`230蔡瑁` `3:nan19_3 -> 14:nan17_2 -> 15:nan1_2 -> 28:nan2_2`,
  // `233华佗` `35:z_38 -> 37:z_40 -> [IK] 39:z_42`, `201张宝` `15:bone15 -> 16:bone88 -> 35:bone91`).
  if (
    upperArmHub !== undefined
    && ((coreBones.lUpperArm === undefined) !== (coreBones.rUpperArm === undefined))
  ) {
    const knownArmRoot = (coreBones.lUpperArm ?? coreBones.rUpperArm)!;
    const knownArmParent = doc.bones[knownArmRoot]?.parent ?? -1;
    const headSpineAnc = coreBones.head !== undefined ? boneAncestors(doc, coreBones.head) : [];
    const knownParentIsSpineShoulderHub = knownArmParent > 0
      && knownArmParent !== coreBones.head
      && knownArmParent !== coreBones.pelvis
      && headSpineAnc.includes(knownArmParent);
    const armSearchHub = knownParentIsSpineShoulderHub ? knownArmParent : upperArmHub;
    if (knownParentIsSpineShoulderHub && coreBones.chest !== knownArmParent) {
      coreBones.chest = knownArmParent;
      const chestPosInHeadSpine = headSpineAnc.indexOf(knownArmParent);
      if (chestPosInHeadSpine >= 2) coreBones.neck = headSpineAnc[1];
      else if (chestPosInHeadSpine === 1) coreBones.neck = undefined;
    }
    const knownArmX = world[knownArmRoot]?.worldX ?? midWorldX;
    const missingSide: 'left' | 'right' = coreBones.lUpperArm === undefined ? 'left' : 'right';
    const protectedSpine = new Set<number>(
      [coreBones.head, coreBones.neck, coreBones.chest, coreBones.torso, coreBones.pelvis, knownArmRoot]
        .filter((b): b is number => b !== undefined && b > 0)
        .flatMap((b) => boneAncestors(doc, b)),
    );
    let bestChain: number[] | null = null;
    let bestArmScore = -Infinity;
    for (const child of children[armSearchHub] ?? []) {
      if (
        child <= 0
        || protectedSpine.has(child)
        || isDescendantOf(doc, child, knownArmRoot)
        || isDescendantOf(doc, child, coreBones.head)
        || isMountSubtree(child)
        || isHelperBone(child)
      ) {
        continue;
      }
      const cName = doc.bones[child]?.name ?? '';
      if (/pifeng|doupeng|cape|wing|chibang|mao|ling|fa|hair|qun|xiabai|dai|^bj_/iu.test(cName)) continue;
      // Walk best linear child chain of character-part bones (`upperArm -> forearm [-> hand]`, including IK target hands).
      const walkArm = (at: number, depth: number): number[] => {
        const nexts = (children[at] ?? []).filter((n) => (
          !isMountSubtree(n)
          && !isHelperBone(n)
          && !tokenize(doc.bones[n]?.name).map(stripDigits).some((s) => EXPLICIT_WEAPON_BONE_STEMS.has(s))
          && (charBonesWithParts.has(n) || (children[n] ?? []).some((gc) => charBonesWithParts.has(gc)))
        ));
        if (!nexts.length || depth >= 4) {
          const ikTips = depth < 4 ? ikTipChildrenForBone(at) : [];
          return ikTips.length ? [at, ikTips[0]] : [at];
        }
        let longest: number[] = [];
        for (const n of nexts) {
          const sub = walkArm(n, depth + 1);
          if (sub.length > longest.length) longest = sub;
        }
        return [at, ...longest];
      };
      const seq = walkArm(child, 1).filter((b) => charBonesWithParts.has(b));
      const bNy = minPartNyByBone.get(child) ?? normY(world[child]?.worldY ?? 0);
      if (seq.length < 2 || bNy >= 0.68) continue;

      const hasWeaponDesc = seq.some((b) => (children[b] ?? []).some((c) => weaponBonesSet.has(c)));
      const hasIkDrive = (doc.ik ?? []).some((ik) => seq.some((b) => ik.bones.includes(b)));
      const risesUpward = (world[seq[seq.length - 1]]?.worldY ?? 0) > (world[seq[0]]?.worldY ?? 0) + 15;
      if (risesUpward && !hasWeaponDesc && !hasIkDrive) continue;
      const childX = world[child]?.worldX ?? midWorldX;
      const oppositeSide = (childX - midWorldX) * (knownArmX - midWorldX) <= 0;
      const armScore = (hasWeaponDesc ? 100 : 0) + (hasIkDrive ? 50 : 0) + (oppositeSide ? 40 : 0) + Math.min(3, seq.length) * 10;
      if (armScore > bestArmScore) {
        bestArmScore = armScore;
        bestChain = seq;
      }
    }
    if (bestChain && bestChain.length >= 2) {
      if (missingSide === 'left') {
        coreBones.lUpperArm = bestChain[0];
        coreBones.lForearm ??= bestChain[1];
        if (bestChain.length >= 3) coreBones.lHand ??= bestChain[2];
      } else {
        coreBones.rUpperArm = bestChain[0];
        coreBones.rForearm ??= bestChain[1];
        if (bestChain.length >= 3) coreBones.rHand ??= bestChain[2];
      }
    }
  }

  // Topological bottom-foot leg chain discovery on `pelvis` for opaque numbered rigs (`210南蛮女卫` `znv*`, `230蔡瑁` `nan*`).
  if (
    coreBones.pelvis !== undefined
    && coreBones.head !== undefined
    && !PURE_CREATURE_NAME_RE.test((template.custom?.name ?? template.templateKey).trim())
    && (coreBones.lFoot === undefined || coreBones.rFoot === undefined)
  ) {
    const upperTree = new Set<number>();
    for (const b of [coreBones.head, coreBones.neck, coreBones.chest, coreBones.lUpperArm, coreBones.rUpperArm]) {
      if (b !== undefined && b > 0) {
        doc.bones.forEach((_, idx) => {
          if (isDescendantOf(doc, idx, b)) upperTree.add(idx);
        });
      }
    }
    const footCands: Array<{ tipBone: number; thighBone: number; wx: number; ny: number }> = [];
    for (let bIdx = 1; bIdx < doc.bones.length; bIdx += 1) {
      if (
        upperTree.has(bIdx)
        || isMountSubtree(bIdx)
        || isHelperBone(bIdx)
        || !charBonesWithParts.has(bIdx)
        || !isDescendantOf(doc, bIdx, coreBones.pelvis)
        || bIdx === coreBones.pelvis
        || bIdx === coreBones.torso
      ) {
        continue;
      }
      // Must be a bottom-zone leaf bone (no lower character-part child bone beneath it).
      const hasLowerPartChild = (children[bIdx] ?? []).some((c) => charBonesWithParts.has(c) || (children[c] ?? []).some((gc) => charBonesWithParts.has(gc)));
      if (hasLowerPartChild) continue;
      const chainToPelvis = boneAncestors(doc, bIdx);
      const pPos = chainToPelvis.indexOf(coreBones.pelvis);
      if (pPos < 2 || pPos > 4) continue;
      const thighBone = chainToPelvis[pPos - 1];
      if (thighBone === coreBones.torso || thighBone === coreBones.chest) continue;
      const tName = doc.bones[thighBone]?.name ?? '';
      if (/qun|xiabai|yibai|dang|dai|pifeng|cape|piaodai/iu.test(tName)) continue;
      const tipNy = maxPartNyByBone.get(bIdx) ?? normY(world[bIdx]?.worldY ?? 0);
      if (tipNy < 0.85) continue;
      footCands.push({ tipBone: bIdx, thighBone, wx: world[bIdx]?.worldX ?? 0, ny: tipNy });
    }
    // Deduplicate by `thighBone` (keep deepest/lowest tip per leg branch).
    const byThigh = new Map<number, { tipBone: number; thighBone: number; wx: number; ny: number }>();
    for (const c of footCands) {
      const prev = byThigh.get(c.thighBone);
      if (!prev || c.ny > prev.ny) byThigh.set(c.thighBone, c);
    }
    const branches = [...byThigh.values()].sort((a, b) => a.wx - b.wx);
    if (branches.length === 2 && coreBones.lFoot === undefined && coreBones.rFoot === undefined) {
      // Right-facing anatomical convention: screen-left (`branches[0]`) = R leg, screen-right (`branches[1]`) = L leg.
      coreBones.rFoot = branches[0].tipBone;
      coreBones.lFoot = branches[1].tipBone;
      fillChainUp('lFoot', 'lShin', 'lThigh', 'rShin', 'rThigh');
      fillChainUp('rFoot', 'rShin', 'rThigh', 'lShin', 'lThigh');
    }
  }

  // Universal Limb-Chain Coherence & Side Reconciliation Pass (Arms + Legs):
  // Guarantees every physical limb branch (`upperArm->forearm->hand` and `thigh->shin->foot`, IK-aware)
  // has strict single-branch lineage (discarding rogue off-subtree bones like `6019甄姬` pelvis `zuoxiaobi6(70)`
  // or leaf `6018董卓` `dz_youdabi_3(51)`), never duplicates a joint on the same bone (`217双刀兵`), and assigns
  // ONE consistent L/R side per physical chain (eliminating all X-crossed / zigzag arms and legs).
  const spineHubs = new Set<number>(
    [0, coreBones.root, coreBones.pelvis, coreBones.torso, coreBones.chest, coreBones.neck, coreBones.head]
      .filter((b): b is number => b !== undefined && b >= 0),
  );
  const canonicalTplKeyForVote = template.custom
    ? `${template.custom.code ?? ''}${template.custom.name ?? ''}`.trim() || template.templateKey
    : template.templateId;
  const verifiedTableForVote = VERIFIED_OPAQUE_PART_ROLES[canonicalTplKeyForVote];
  const partsByBone = new Map<number, Array<{ regionName: string; slotName: string; inIdle: boolean }>>();
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    if (!part.attachmentUses.length || isLikelyWeaponOrFxPart(part, doc)) continue;
    const pUse = liveIndex.primaryUseOf(part.regionName);
    const sIdx = pUse?.slotIndex ?? part.attachmentUses[0].slotIndex;
    const sb = doc.slots[sIdx]?.bone ?? -1;
    if (sb <= 0) continue;
    const arr = partsByBone.get(sb);
    const rec = { regionName: part.regionName, slotName: doc.slots[sIdx]?.name ?? '', inIdle: Boolean(pUse?.inIdle) };
    if (arr) arr.push(rec);
    else partsByBone.set(sb, [rec]);
  }

  const voteBranchSide = (bonesInBranch: readonly number[]): { scoreLeft: number; avgX: number } => {
    let scoreLeft = 0;
    let sumX = 0;
    let countX = 0;
    for (const bIdx of bonesInBranch) {
      if (world[bIdx]) {
        sumX += world[bIdx].worldX;
        countX += 1;
      }
      const bName = doc.bones[bIdx]?.name ?? '';
      const bExpL = EXPLICIT_LEFT_RE.test(bName) || EXPLICIT_LEFT_RE.test(stripRigPrefix(bName));
      const bExpR = EXPLICIT_RIGHT_RE.test(bName) || EXPLICIT_RIGHT_RE.test(stripRigPrefix(bName));
      if (bExpL && !bExpR) scoreLeft += 1.5;
      else if (bExpR && !bExpL) scoreLeft -= 1.5;
      else {
        const bSide = detectSideFromStrings([bName]);
        if (bSide === 'left') scoreLeft += 0.75;
        else if (bSide === 'right') scoreLeft -= 0.75;
      }
      for (const p of partsByBone.get(bIdx) ?? []) {
        const wMult = p.inIdle ? 2 : 0.75;
        const ver = verifiedTableForVote?.[p.regionName];
        if (ver) {
          if (/^l_/u.test(ver.anatomyRole) || /^L\s/u.test(ver.label)) scoreLeft += 4 * wMult;
          else if (/^r_/u.test(ver.anatomyRole) || /^R\s/u.test(ver.label)) scoreLeft -= 4 * wMult;
          continue;
        }
        const sExpL = EXPLICIT_LEFT_RE.test(p.slotName) || EXPLICIT_LEFT_RE.test(stripRigPrefix(p.slotName));
        const sExpR = EXPLICIT_RIGHT_RE.test(p.slotName) || EXPLICIT_RIGHT_RE.test(stripRigPrefix(p.slotName));
        if (sExpL && !sExpR) scoreLeft += 2 * wMult;
        else if (sExpR && !sExpL) scoreLeft -= 2 * wMult;
        else {
          const pSide = detectSideFromStrings([p.slotName, p.regionName]);
          if (pSide === 'left') scoreLeft += 1 * wMult;
          else if (pSide === 'right') scoreLeft -= 1 * wMult;
        }
      }
    }
    return { scoreLeft, avgX: countX ? sumX / countX : midWorldX };
  };

  const reconcileLimbPair = (
    kind: 'arm' | 'leg',
    lUpperKey: 'lUpperArm' | 'lThigh',
    lMidKey: 'lForearm' | 'lShin',
    lTipKey: 'lHand' | 'lFoot',
    rUpperKey: 'rUpperArm' | 'rThigh',
    rMidKey: 'rForearm' | 'rShin',
    rTipKey: 'rHand' | 'rFoot',
  ) => {
    const hub = kind === 'arm' ? (coreBones.chest ?? coreBones.torso) : coreBones.pelvis;
    const isValidLimbBone = (b: number | undefined, role: 'upper' | 'mid' | 'tip'): b is number => {
      if (b === undefined || b <= 0 || spineHubs.has(b) || isSpineAncestor(b) || isMountSubtree(b) || isHelperBone(b)) return false;
      if ((role === 'upper' || role === 'mid') && ikTargetsSet.has(b)) return false;
      if (kind === 'arm' && hub !== undefined && role !== 'tip') {
        // Forearm/upperArm MUST descend from the upper-body hub (`chest ?? torso`) when other arm bones do,
        // blocking pelvis skirt bones like `6019甄姬` `70:zuoxiaobi6`!
        const anyUpperOnHub = [coreBones[lUpperKey], coreBones[rUpperKey]].some((u) => u !== undefined && !isSpineAncestor(u) && isDescendantOf(doc, u, hub));
        if (anyUpperOnHub && !isDescendantOf(doc, b, hub)) return false;
      }
      if (kind === 'leg' && coreBones.chest !== undefined && coreBones.chest !== coreBones.pelvis && isDescendantOf(doc, b, coreBones.chest)) return false;
      return true;
    };

    const seedUppers = [coreBones[lUpperKey], coreBones[rUpperKey]].filter((b): b is number => isValidLimbBone(b, 'upper'));
    const seedMids = [coreBones[lMidKey], coreBones[rMidKey]].filter((b): b is number => isValidLimbBone(b, 'mid'));
    const seedTips = [coreBones[lTipKey], coreBones[rTipKey]].filter((b): b is number => isValidLimbBone(b, 'tip'));

    // Build physical branches by clustering connected `{ upper, mid, tip }` bones (`isLimbConnected`).
    type LimbBranch = { upper?: number; mid?: number; tip?: number };
    const branches: LimbBranch[] = [];
    const belongsToBranch = (br: LimbBranch, bone: number): boolean => {
      const members = [br.upper, br.mid, br.tip].filter((x): x is number => x !== undefined);
      return members.some((m) => m === bone || isLimbConnected(m, bone) || isLimbConnected(bone, m));
    };
    const addToBranch = (bone: number, slot: 'upper' | 'mid' | 'tip') => {
      let br = branches.find((b) => belongsToBranch(b, bone));
      if (!br) {
        br = {};
        branches.push(br);
      }
      if (br[slot] === undefined) {
        br[slot] = bone;
      } else if (br[slot] !== bone) {
        // Prefer bone that is strictly on the spine-to-tip lineage rather than a side leaf (e.g. `6018董卓` `20:bone33` over leaf `51:dz_youdabi_3`).
        const cur = br[slot]!;
        if (slot === 'upper' && isLimbConnected(bone, cur)) br[slot] = bone;
        else if (slot === 'tip' && isLimbConnected(cur, bone)) br[slot] = bone;
      }
    };
    // Seed distal tips & mids first (strongest kinematic anchors), then uppers.
    for (const t of seedTips) addToBranch(t, 'tip');
    for (const m of seedMids) addToBranch(m, 'mid');
    for (const u of seedUppers) {
      const existing = branches.find((b) => belongsToBranch(b, u));
      if (existing) {
        if (existing.upper === undefined) existing.upper = u;
        else if (isLimbConnected(u, existing.upper)) existing.upper = u;
      } else {
        branches.push({ upper: u });
      }
    }

    // Merge branches if a newly-added upper bridged two fragments (e.g. IK or intermediate bone).
    for (let i = 0; i < branches.length; i += 1) {
      for (let j = i + 1; j < branches.length; j += 1) {
        const bi = branches[i];
        const bj = branches[j];
        const bjBones = [bj.upper, bj.mid, bj.tip].filter((x): x is number => x !== undefined);
        if (bjBones.some((b) => belongsToBranch(bi, b))) {
          bi.upper ??= bj.upper;
          bi.mid ??= bj.mid;
          bi.tip ??= bj.tip;
          branches.splice(j, 1);
          j -= 1;
        }
      }
    }

    // Normalize internal lineage within each branch (`upper -> mid -> tip`):
    for (const br of branches) {
      // Drop leaf `upper` if `mid` or `tip` exists and `upper` is NOT an ancestor of it (`6018董卓` `51:dz_youdabi_3` -> `20:bone33`!).
      if (br.upper !== undefined && br.mid !== undefined && br.upper !== br.mid && !isLimbConnected(br.upper, br.mid)) {
        br.upper = undefined;
      }
      if (br.upper !== undefined && br.tip !== undefined && br.upper !== br.tip && !isLimbConnected(br.upper, br.tip)) {
        br.upper = undefined;
      }
      if (br.mid !== undefined && br.tip !== undefined && br.mid !== br.tip && !isLimbConnected(br.mid, br.tip)) {
        br.mid = undefined;
      }

      // Advance `tip` if `tip === mid` and `mid` has a direct non-weapon hand/foot child (`217双刀兵` `12:zuoshou -> 13:zuoshou2`).
      if (br.mid !== undefined && br.tip === br.mid) {
        const directTip = (children[br.mid] ?? []).find((c) => (
          !isMountSubtree(c)
          && !isHelperBone(c)
          && !weaponBonesSet.has(c)
          && (charBonesWithParts.has(c) || (children[c] ?? []).some((gc) => weaponBonesSet.has(gc)))
        ));
        if (directTip !== undefined) {
          br.tip = directTip;
        } else {
          const ikTip = ikTipChildrenForBone(br.mid)[0];
          if (ikTip !== undefined) br.tip = ikTip;
          else br.mid = undefined;
        }
      }

      // Advance leg `tip` if `tip` is actually a shin carrying a dedicated lower foot child (`217双刀兵` `6:zuojiao -> 31:jiao1`).
      if (kind === 'leg' && br.tip !== undefined) {
        const footChild = (children[br.tip] ?? []).find((c) => (
          !isMountSubtree(c)
          && !isHelperBone(c)
          && charBonesWithParts.has(c)
          && (
            (partsByBone.get(c) ?? []).some((p) => FOOT_RE.test(p.slotName) || FOOT_RE.test(p.regionName))
            || FOOT_RE.test(doc.bones[c]?.name ?? '')
          )
          && (maxPartNyByBone.get(c) ?? normY(world[c]?.worldY ?? 0)) > 0.85
        ));
        if (footChild !== undefined) {
          const prevTip = br.tip;
          const prevMid = br.mid;
          if (br.upper === undefined && prevMid !== undefined && prevMid !== prevTip) br.upper = prevMid;
          br.mid = prevTip;
          br.tip = footChild;
        }
      }

      // Fill missing intermediate `mid` strictly between `upper` and `tip` (`6019甄姬` `10:bone8 -> 11:bone9 -> 12:bone10`).
      if (br.upper !== undefined && br.tip !== undefined && br.mid === undefined) {
        const tipBone = br.tip;
        const p = doc.bones[tipBone]?.parent ?? -1;
        if (p > 0 && p !== br.upper && isDescendantOf(doc, p, br.upper)) {
          br.mid = p;
        } else {
          // Check IK chain `[upper, mid]` driving `tip`:
          const ikMid = (doc.ik ?? []).find((ik) => (
            ik.bones.length >= 2
            && ik.bones[0] === br.upper
            && ik.target > 0
            && (tipBone === ik.target || isDescendantOf(doc, tipBone, ik.target))
          ))?.bones[1];
          if (ikMid !== undefined && ikMid > 0 && ikMid !== br.upper) br.mid = ikMid;
        }
      }

      // Fill missing `mid` above `tip` when `upper` is also missing (IK-aware for `200刀兵`/`202长枪兵`).
      if (br.tip !== undefined && br.mid === undefined && br.upper === undefined) {
        const ik = ikDriverForTip(br.tip);
        if (ik && ik.bones.length >= 2) {
          const ikTop = ik.bones[0];
          const ikMid = ik.bones[ik.bones.length - 1];
          if (ikTop > 0 && !spineHubs.has(ikTop) && !isSpineAncestor(ikTop)) br.upper = ikTop;
          if (ikMid > 0 && ikMid !== ikTop && !spineHubs.has(ikMid) && !isSpineAncestor(ikMid)) br.mid = ikMid;
        } else {
          const p = doc.bones[br.tip]?.parent ?? -1;
          if (p > 0 && !ikTargetsSet.has(p) && !spineHubs.has(p) && !isSpineAncestor(p)) {
            const gp = doc.bones[p]?.parent ?? -1;
            if (gp > 0 && !ikTargetsSet.has(gp) && !spineHubs.has(gp) && !isSpineAncestor(gp)) {
              br.mid = p;
              br.upper = gp;
            } else {
              // 2-bone limb (`pelvis -> thigh -> foot`): leave `mid` undefined so thigh & knee don't collapse!
              br.upper = p;
            }
          }
        }
      }

      // Fill missing `upper` above `mid` (`6018董卓` `21:bone35 -> 20:bone33`).
      if (br.mid !== undefined && br.upper === undefined) {
        const p = doc.bones[br.mid]?.parent ?? -1;
        if (p > 0 && !ikTargetsSet.has(p) && !spineHubs.has(p) && !isSpineAncestor(p) && !isMountSubtree(p) && !isHelperBone(p)) {
          br.upper = p;
        }
      }

      // Deduplicate degenerate `upper === mid` on 2-bone legs (`506魔神张角` `29:z_youdatui -> 30:z_youjiao`).
      if (br.upper !== undefined && br.mid === br.upper) {
        br.mid = undefined;
      }
      if (br.upper !== undefined && br.tip === br.upper) {
        br.tip = undefined;
      }
    }

    // Keep the top 2 strongest physical branches (by joint count + character part count).
    const scored = branches
      .map((br) => {
        const list = [br.upper, br.mid, br.tip].filter((x): x is number => x !== undefined);
        const vote = voteBranchSide(list);
        const partHits = list.reduce((acc, b) => acc + (partsByBone.get(b)?.length ?? 0), 0);
        return { br, list, vote, strength: list.length * 10 + partHits };
      })
      .filter((x) => x.list.length > 0)
      .sort((a, b) => b.strength - a.strength)
      .slice(0, 2);

    if (scored.length === 0) {
      coreBones[lUpperKey] = undefined;
      coreBones[lMidKey] = undefined;
      coreBones[lTipKey] = undefined;
      coreBones[rUpperKey] = undefined;
      coreBones[rMidKey] = undefined;
      coreBones[rTipKey] = undefined;
      return;
    }

    let leftBr: LimbBranch | undefined;
    let rightBr: LimbBranch | undefined;
    if (scored.length === 1) {
      const only = scored[0];
      const isLeft = only.vote.scoreLeft !== 0
        ? only.vote.scoreLeft > 0
        : only.vote.avgX >= midWorldX;
      if (isLeft) leftBr = only.br;
      else rightBr = only.br;
    } else {
      const [a, b] = scored;
      const diff = a.vote.scoreLeft - b.vote.scoreLeft;
      if (Math.abs(diff) >= 0.5) {
        if (diff > 0) {
          leftBr = a.br;
          rightBr = b.br;
        } else {
          rightBr = a.br;
          leftBr = b.br;
        }
      } else {
        // Pure anatomical right-facing tie-breaker: larger worldX (screen-right) = L, smaller worldX (screen-left) = R.
        if (a.vote.avgX >= b.vote.avgX) {
          leftBr = a.br;
          rightBr = b.br;
        } else {
          rightBr = a.br;
          leftBr = b.br;
        }
      }
    }

    // Never share a joint bone across left and right branches (e.g. a common hip/skirt parent above both feet on `35003周姬女仆皮肤`).
    if (leftBr && rightBr) {
      const shared = new Set<number>();
      for (const b of [leftBr.upper, leftBr.mid, leftBr.tip]) {
        if (b !== undefined && [rightBr.upper, rightBr.mid, rightBr.tip].includes(b)) shared.add(b);
      }
      if (shared.size > 0) {
        if (leftBr.upper !== undefined && shared.has(leftBr.upper)) leftBr.upper = undefined;
        if (leftBr.mid !== undefined && shared.has(leftBr.mid)) leftBr.mid = undefined;
        if (leftBr.tip !== undefined && shared.has(leftBr.tip)) leftBr.tip = undefined;
        if (rightBr.upper !== undefined && shared.has(rightBr.upper)) rightBr.upper = undefined;
        if (rightBr.mid !== undefined && shared.has(rightBr.mid)) rightBr.mid = undefined;
        if (rightBr.tip !== undefined && shared.has(rightBr.tip)) rightBr.tip = undefined;
      }
    }

    coreBones[lUpperKey] = leftBr?.upper;
    coreBones[lMidKey] = leftBr?.mid;
    coreBones[lTipKey] = leftBr?.tip;
    coreBones[rUpperKey] = rightBr?.upper;
    coreBones[rMidKey] = rightBr?.mid;
    coreBones[rTipKey] = rightBr?.tip;
  };

  reconcileLimbPair('arm', 'lUpperArm', 'lForearm', 'lHand', 'rUpperArm', 'rForearm', 'rHand');
  reconcileLimbPair('leg', 'lThigh', 'lShin', 'lFoot', 'rThigh', 'rShin', 'rFoot');

  // Determine archetype (`humanoid` vs `mounted_composite` vs `quadruped_creature`).
  // Never match surname substrings like `司马` (`502魔神司马懿`) or `马超` as creatures!
  const rawName = (template.custom?.name ?? template.templateKey).trim();
  const hasArms = coreBones.lUpperArm !== undefined || coreBones.rUpperArm !== undefined || coreBones.lHand !== undefined || coreBones.rHand !== undefined;
  const hasRiderHeadAndTorso = coreBones.head !== undefined && (coreBones.pelvis !== undefined || coreBones.torso !== undefined);
  const pureCreatureName = PURE_CREATURE_NAME_RE.test(rawName);
  let archetype: TemplateRigArchetype = 'humanoid';
  if (pureCreatureName && !hasArms) {
    archetype = 'quadruped_creature';
  } else if (coreBones.mountRoot !== undefined && hasRiderHeadAndTorso && (hasArms || !pureCreatureName)) {
    archetype = 'mounted_composite';
  } else if (
    !hasArms
    && (
      pureCreatureName
      || (mountBoneCount >= 3 && !hasRiderHeadAndTorso)
      || (spanX > spanY * 1.35 && coreBones.head === undefined)
    )
  ) {
    archetype = 'quadruped_creature';
  }

  return { coreBones, archetype, riderRoots };
}

/** Infers explicit character facing (`'right' | 'left' | 'front'`): respects non-auto overrides and defaults all SA rigs to `'right'`. */
export function inferTemplateFacing(
  template: StaticTemplate,
  _doc: SkelDoc,
  _world: readonly BoneWorld[],
  _coreBones: TemplateCoreBones,
  _partBoundsByRegion: ReadonlyMap<string, AttachmentWorldBounds>,
): TemplateFacing {
  const isAutoCalibrated = template.custom?.rigProfile?.calibratedBy === 'auto-topology';
  if (template.custom?.rigProfile?.facing && !isAutoCalibrated) return template.custom.rigProfile.facing;
  if ((template.custom?.faces === 'right' || template.custom?.faces === 'left') && !isAutoCalibrated) return template.custom.faces;
  return 'right';
}

function isProtectedCoreLimbOrSpineSubtree(bone: number, coreBones: TemplateCoreBones): boolean {
  const coreSet = new Set<number>(
    [
      coreBones.pelvis,
      coreBones.torso,
      coreBones.chest,
      coreBones.neck,
      coreBones.head,
      coreBones.lUpperArm,
      coreBones.lForearm,
      coreBones.lHand,
      coreBones.rUpperArm,
      coreBones.rForearm,
      coreBones.rHand,
      coreBones.lThigh,
      coreBones.lShin,
      coreBones.lFoot,
      coreBones.rThigh,
      coreBones.rShin,
      coreBones.rFoot,
    ].filter((b): b is number => b !== undefined && b >= 0),
  );
  return coreSet.has(bone);
}

const VERIFIED_OPAQUE_PART_ROLES: Readonly<Record<string, Readonly<Record<string, { kind: TemplatePartKind; anatomyRole: TemplateAnatomyRole; label: string; isCoreAnatomy?: boolean }>>>> = {
  '233华佗': {
    h_104: { kind: 'body', anatomyRole: 'ribbon', label: 'RIBBON' },
    h_111: { kind: 'body', anatomyRole: 'ribbon', label: 'L RIBBON' },
    h_123: { kind: 'body', anatomyRole: 'skirt', label: 'R SKIRT' },
    h_125: { kind: 'body', anatomyRole: 'skirt', label: 'L SKIRT' },
    h_126: { kind: 'body', anatomyRole: 'torso', label: 'BELT' },
    h_127: { kind: 'body', anatomyRole: 'torso', label: 'TORSO', isCoreAnatomy: true },
    h_129: { kind: 'body', anatomyRole: 'skirt', label: 'FRONT HEM' },
    h_130: { kind: 'body', anatomyRole: 'torso', label: 'WAIST', isCoreAnatomy: true },
    h_136: { kind: 'limb', anatomyRole: 'l_hand', label: 'L HAND', isCoreAnatomy: true },
    h_14: { kind: 'limb', anatomyRole: 'l_hand', label: 'L HAND', isCoreAnatomy: true },
    h_138: { kind: 'weapon', anatomyRole: 'weapon', label: 'WEAPON' },
    h_139: { kind: 'weapon', anatomyRole: 'weapon', label: 'WEAPON' },
    h_144: { kind: 'body', anatomyRole: 'l_forearm', label: 'L FOREARM', isCoreAnatomy: true },
    h_148: { kind: 'ornament', anatomyRole: 'ornament', label: 'ORNAMENT' },
    h_149: { kind: 'body', anatomyRole: 'l_upper_arm', label: 'L UP-ARM', isCoreAnatomy: true },
    h_159: { kind: 'ornament', anatomyRole: 'ornament', label: 'ORNAMENT' },
    h_160: { kind: 'ornament', anatomyRole: 'ornament', label: 'ORNAMENT' },
    h_161: { kind: 'body', anatomyRole: 'cape', label: 'CAPE' },
    kuabao: { kind: 'ornament', anatomyRole: 'ornament', label: 'HIP GUARD' },
  },
  '210南蛮女卫': {
    znv1: { kind: 'body', anatomyRole: 'front_hair', label: 'HELMET' },
    znvhou: { kind: 'ornament', anatomyRole: 'ornament', label: 'ORNAMENT' },
    znv36: { kind: 'ornament', anatomyRole: 'ornament', label: 'L EARRING' },
    znv4: { kind: 'ornament', anatomyRole: 'ornament', label: 'R EARRING' },
    znv3: { kind: 'body', anatomyRole: 'back_hair', label: 'BACK HAIR' },
    znv9: { kind: 'body', anatomyRole: 'back_hair', label: 'BACK HAIR' },
    znv13: { kind: 'body', anatomyRole: 'r_upper_arm', label: 'R SLEEVE' },
    znv31: { kind: 'body', anatomyRole: 'l_upper_arm', label: 'L SLEEVE' },
    znv18: { kind: 'body', anatomyRole: 'torso', label: 'BELT' },
    znv28: { kind: 'body', anatomyRole: 'torso', label: 'WAIST', isCoreAnatomy: true },
    znv21: { kind: 'body', anatomyRole: 'skirt', label: 'R SKIRT' },
    znv22: { kind: 'body', anatomyRole: 'skirt', label: 'FRONT HEM' },
    znv23: { kind: 'body', anatomyRole: 'skirt', label: 'L SKIRT' },
    znv26: { kind: 'body', anatomyRole: 'r_thigh', label: 'R THIGH', isCoreAnatomy: true },
    znv24: { kind: 'body', anatomyRole: 'r_shin', label: 'R SHIN', isCoreAnatomy: true },
    znv24_1: { kind: 'limb', anatomyRole: 'r_foot', label: 'R FOOT', isCoreAnatomy: true },
    znv27: { kind: 'body', anatomyRole: 'l_thigh', label: 'L THIGH', isCoreAnatomy: true },
    znv25: { kind: 'body', anatomyRole: 'l_shin', label: 'L SHIN', isCoreAnatomy: true },
    znv25_1: { kind: 'limb', anatomyRole: 'l_foot', label: 'L FOOT', isCoreAnatomy: true },
    znv38: { kind: 'body', anatomyRole: 'ribbon', label: 'RIBBON' },
  },
  '230蔡瑁': {
    nan19_2: { kind: 'body', anatomyRole: 'torso', label: 'TORSO', isCoreAnatomy: true },
    nan19_21: { kind: 'body', anatomyRole: 'torso', label: 'TORSO', isCoreAnatomy: true },
    nan4_2: { kind: 'body', anatomyRole: 'torso', label: 'BELT' },
    nan4_21: { kind: 'body', anatomyRole: 'torso', label: 'BELT' },
    nan23_2: { kind: 'body', anatomyRole: 'skirt', label: 'FRONT HEM' },
    nan23_21: { kind: 'body', anatomyRole: 'skirt', label: 'FRONT HEM' },
    nan14_1: { kind: 'body', anatomyRole: 'skirt', label: 'R HIP GUARD' },
    nan14_11: { kind: 'body', anatomyRole: 'skirt', label: 'R HIP GUARD' },
    nan21_2: { kind: 'body', anatomyRole: 'skirt', label: 'L HIP GUARD' },
    nan21_21: { kind: 'body', anatomyRole: 'skirt', label: 'L HIP GUARD' },
    nan17_2: { kind: 'body', anatomyRole: 'r_upper_arm', label: 'R UP-ARM', isCoreAnatomy: true },
    nan1_2: { kind: 'body', anatomyRole: 'r_forearm', label: 'R FOREARM', isCoreAnatomy: true },
    nan32_2: { kind: 'limb', anatomyRole: 'l_hand', label: 'L HAND', isCoreAnatomy: true },
    nan3_2: { kind: 'weapon', anatomyRole: 'weapon', label: 'WEAPON' },
    nan26_1: { kind: 'body', anatomyRole: 'l_upper_arm', label: 'L UP-ARM', isCoreAnatomy: true },
    nan31_2: { kind: 'body', anatomyRole: 'l_forearm', label: 'L FOREARM', isCoreAnatomy: true },
    nan6_1: { kind: 'limb', anatomyRole: 'r_hand', label: 'R HAND', isCoreAnatomy: true },
    sho: { kind: 'limb', anatomyRole: 'l_hand', label: 'L HAND', isCoreAnatomy: true },
    nan34_2: { kind: 'weapon', anatomyRole: 'weapon', label: 'WEAPON' },
    nan24_2: { kind: 'body', anatomyRole: 'r_thigh', label: 'R THIGH', isCoreAnatomy: true },
    nan22_2: { kind: 'body', anatomyRole: 'r_shin', label: 'R SHIN', isCoreAnatomy: true },
    nan27_2: { kind: 'limb', anatomyRole: 'l_foot', label: 'L FOOT', isCoreAnatomy: true },
    nan28_2: { kind: 'limb', anatomyRole: 'r_foot', label: 'R FOOT', isCoreAnatomy: true },
    nan26_2: { kind: 'body', anatomyRole: 'l_thigh', label: 'L THIGH', isCoreAnatomy: true },
    nan25_2: { kind: 'body', anatomyRole: 'l_shin', label: 'L SHIN', isCoreAnatomy: true },
    tuofa: { kind: 'body', anatomyRole: 'back_hair', label: 'BACK HAIR' },
  },
  '6011郭嘉': {
    '00z_511': { kind: 'weapon', anatomyRole: 'weapon', label: 'WEAPON' },
    '00z_5': { kind: 'weapon', anatomyRole: 'weapon', label: 'WEAPON' },
  },
  '6002赵忠': {
    ko: { kind: 'weapon', anatomyRole: 'weapon', label: 'WEAPON' },
  },
  '6028吕布': {
    '00z_361': { kind: 'body', anatomyRole: 'cape', label: 'CAPE' },
  },
  '207胡轸': {
    '00z_25': { kind: 'body', anatomyRole: 'shoulder_armor', label: 'L SHLDR' },
    '00z_451': { kind: 'body', anatomyRole: 'cape', label: 'CAPE' },
  },
  '228庞德': {
    '00z_10': { kind: 'body', anatomyRole: 'shoulder_armor', label: 'R SHLDR' },
    '00z_25': { kind: 'body', anatomyRole: 'shoulder_armor', label: 'L SHLDR' },
    '00z_361': { kind: 'body', anatomyRole: 'ribbon', label: 'RIBBON' },
  },
  '主角召唤（红色）': {
    '00z_11': { kind: 'body', anatomyRole: 'cape', label: 'CAPE' },
    '00z_45': { kind: 'body', anatomyRole: 'cape', label: 'CAPE' },
  },
  '主角召唤（金色）': {
    '00z_11': { kind: 'body', anatomyRole: 'cape', label: 'CAPE' },
    '00z_45': { kind: 'body', anatomyRole: 'cape', label: 'CAPE' },
  },
  '主角2': {
    aa1: { kind: 'ornament', anatomyRole: 'ornament', label: 'ORNAMENT' },
    aa2: { kind: 'ornament', anatomyRole: 'ornament', label: 'ORNAMENT' },
  },
};

function isWideHangingSleeveGeometry(
  part: TemplateOriginalPart,
  doc: SkelDoc,
  world: readonly BoneWorld[],
  coreBones: TemplateCoreBones,
  bounds: AttachmentWorldBounds | undefined,
  spanX: number,
  spanY: number,
  isLeft: boolean,
): boolean {
  const defaultSkin = doc.skins[0];
  const coreArmSet = new Set<number>(
    [
      coreBones.lUpperArm, coreBones.lForearm, coreBones.lHand,
      coreBones.rUpperArm, coreBones.rForearm, coreBones.rHand,
    ].filter((b): b is number => b !== undefined && b >= 0),
  );
  const spineRootSet = new Set<number>(
    [0, coreBones.root, coreBones.pelvis, coreBones.torso, coreBones.chest, coreBones.neck, coreBones.head]
      .filter((b): b is number => b !== undefined && b >= 0),
  );
  const armSubtreeRoot = isLeft
    ? (coreBones.lUpperArm ?? coreBones.lForearm)
    : (coreBones.rUpperArm ?? coreBones.rForearm);

  let hasSleeveBoneName = false;
  const extraDrapeBones = new Set<number>();
  if (defaultSkin) {
    for (const use of part.attachmentUses) {
      const group = defaultSkin.slots.find((g) => g.slot === use.slotIndex);
      if (!group) continue;
      for (const entry of group.entries) {
        if (entry.attachment.type !== 'mesh' || !entry.attachment.vertices.weighted) continue;
        if (attachmentPath(doc, entry.key, entry.attachment) !== part.regionName) continue;
        for (const pv of entry.attachment.vertices.perVertex) {
          for (const [bIdx, , , w] of pv) {
            if (w <= 0.02 || bIdx < 0 || bIdx >= doc.bones.length) continue;
            const bName = (doc.bones[bIdx]?.name ?? '').toLowerCase();
            if (/xiuzi|yixiu|xiu\d*$|sleeve/iu.test(bName)) {
              hasSleeveBoneName = true;
            }
            if (coreArmSet.has(bIdx) || spineRootSet.has(bIdx)) continue;
            if (
              /xiu|sleeve|xiaobi\d|piao|bai|drape/iu.test(bName)
              || isDescendantOf(doc, bIdx, armSubtreeRoot)
            ) {
              extraDrapeBones.add(bIdx);
            }
          }
        }
      }
    }
  }
  if (hasSleeveBoneName || extraDrapeBones.size >= 2) return true;

  const handBone = isLeft ? coreBones.lHand : coreBones.rHand;
  if (bounds && handBone !== undefined && world[handBone]) {
    const dropBelowHand = (world[handBone].worldY - bounds.minY) / Math.max(20, spanY);
    if (
      dropBelowHand >= 0.12
      && bounds.height >= 0.16 * spanY
      && bounds.width >= 0.08 * spanX
    ) {
      return true;
    }
  }
  return false;
}

function classifySinglePart(
  templateKey: string,
  part: TemplateOriginalPart,
  doc: SkelDoc,
  world: readonly BoneWorld[],
  coreBones: TemplateCoreBones,
  archetype: TemplateRigArchetype,
  bounds: AttachmentWorldBounds | undefined,
  normY: (wy: number) => number,
  normX: (wx: number) => number,
  spanX: number,
  spanY: number,
  aliasMasterByRect: ReadonlyMap<string, string>,
  liveIndex: LiveAttachmentIndex,
  dominantMeshBoneByRegion: ReadonlyMap<string, number>,
  riderRoots: ReadonlySet<number>,
): TemplatePartRoleEntry {
  const { regionName, region, attachmentUses } = part;
  const rectKey = `${region.pageName}:${region.x},${region.y},${region.packedWidth},${region.packedHeight}`;
  const aliasMaster = aliasMasterByRect.get(rectKey);
  const sharedAtlasAliasOf = aliasMaster && aliasMaster !== regionName ? aliasMaster : undefined;

  // 1. Dead unreferenced atlas slices (`225于禁` 56 unused regions, `6029周瑜` 16 unused regions)!
  if (attachmentUses.length === 0) {
    return {
      kind: 'effect',
      anatomyRole: 'unused',
      label: 'UNUSED',
      isCoreAnatomy: false,
      isUnused: true,
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  const base = regionName.split('/').at(-1) ?? regionName;
  const lower = base.toLowerCase();
  const liveUses = liveIndex.effectiveUsesOf(regionName);
  const primaryUse = liveIndex.primaryUseOf(regionName);
  const slotIndices = liveUses.length
    ? [
        primaryUse!.slotIndex,
        ...liveUses.map((u) => u.slotIndex).filter((s) => s !== primaryUse!.slotIndex),
      ]
    : attachmentUses.map((u) => u.slotIndex);
  const slotNames = liveUses.length
    ? [
        primaryUse!.slotName,
        ...liveUses.map((u) => u.slotName).filter((n) => n !== primaryUse!.slotName),
      ]
    : attachmentUses.map((u) => u.slotName);
  const primarySlot = doc.slots[slotIndices[0]];
  const slotBone = primarySlot?.bone ?? 0;
  const primaryBone = dominantMeshBoneByRegion.get(regionName) ?? slotBone;
  const immediateBoneName = (doc.bones[primaryBone]?.name ?? '').toLowerCase();
  const boneChainNames = boneAncestors(doc, primaryBone).map((b) => doc.bones[b]?.name ?? '');
  const allNames = [base, ...slotNames, ...boneChainNames];
  const ownTokens = [base, ...slotNames].flatMap(tokenize);
  const ownStems = new Set(ownTokens.map(stripDigits));

  // Penetrate `slotName` and immediate `boneName` when `regionName` is an opaque index (`00z_19`, `11z_22`, etc.).
  const rawOwnPool = [lower, ...slotNames.map((s) => s.toLowerCase())];
  const strippedOwnPool = rawOwnPool.map(stripRigPrefix);
  const ownPool = [...strippedOwnPool, ...rawOwnPool];
  const fullPool = [
    ...ownPool,
    ...(immediateBoneName ? [stripRigPrefix(immediateBoneName), immediateBoneName] : []),
  ];
  const matchesOwn = (re: RegExp) => ownPool.some((s) => re.test(s));
  const matchesAny = (re: RegExp) => fullPool.some((s) => re.test(s));
  const switchViewPrefix = /^(?:b|bk|back|bei)_/iu.test(lower)
    ? 'BK '
    : /^(?:c|alt)_/iu.test(lower)
      ? 'ALT '
      : '';
  const withSwitch = (lbl: string): string => sanitizeSlotLabel(
    switchViewPrefix && !lbl.startsWith('BK ') && !lbl.startsWith('ALT ')
      ? labelWithPrefix(lbl, switchViewPrefix.trim())
      : lbl,
  );

  // 2. Blend-mode analysis:
  //    - Multiply-only or explicit ground shadow => `shadow_multiply` (`effect` lane)
  //    - Pure additive/screen (no `normal` slot use!) or sequence folder => `effect`
  //    - Primary `normal` + secondary `additive` glow (`502魔神司马懿` 30+ parts!) => RESCUED as real character/weapon/mount part with `sharedAdditiveGlow: true`!
  const hasNormalLikeUse = attachmentUses.some((u) => u.blendMode === null || u.blendMode === 'normal');
  const hasAdditiveUse = attachmentUses.some((u) => u.blendMode === 'additive' || u.blendMode === 'screen');
  const allMultiply = attachmentUses.every((u) => u.blendMode === 'multiply');
  if (allMultiply || MULTIPLY_SHADOW_RE.test(base) || attachmentUses.every((u) => MULTIPLY_SHADOW_RE.test(u.slotName))) {
    return {
      kind: 'effect',
      anatomyRole: 'shadow_multiply',
      label: 'SHADOW',
      isCoreAnatomy: false,
      multiplyShadow: true,
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (
    regionName.includes('/')
    || (!hasNormalLikeUse && hasAdditiveUse)
    || EFFECT_WORD_RE.test(base)
    || attachmentUses.every((u) => EFFECT_WORD_RE.test(u.slotName))
  ) {
    return {
      kind: 'effect',
      anatomyRole: 'effect',
      label: 'EFFECT',
      isCoreAnatomy: false,
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  const sharedAdditiveGlow = hasNormalLikeUse && hasAdditiveUse ? true : undefined;
  const ny = bounds ? normY(bounds.cy) : normY(world[primaryBone]?.worldY ?? 0);
  const nx = bounds ? normX(bounds.cx) : normX(world[primaryBone]?.worldX ?? 0);
  // Prioritize `primarySlot.name` and `boneChainNames` over recycled `slotNames`/`regionName` so an image reused on the opposite slot gets its true physical side!
  const side = detectSideFromStrings([primarySlot?.name, ...boneChainNames, ...slotNames, base]) ?? (nx < -0.14 ? 'left' : nx > 0.14 ? 'right' : null);
  const sidePrefix = side === 'left' ? 'L ' : side === 'right' ? 'R ' : '';

  // 2b. Visually verified nameless sprite table (`233华佗` `h_*`, `210南蛮女卫` `znv*`, `230蔡瑁` `nan*`, `6011郭嘉` `00z_511`, etc.).
  const verifiedOpaque = VERIFIED_OPAQUE_PART_ROLES[templateKey]?.[regionName];
  if (verifiedOpaque) {
    return {
      kind: verifiedOpaque.kind,
      anatomyRole: verifiedOpaque.anatomyRole,
      label: sanitizeSlotLabel(verifiedOpaque.label),
      isCoreAnatomy: Boolean(verifiedOpaque.isCoreAnatomy),
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  // 3. Mount subtree / mount tokens (in `mounted_composite`, keep mount parts in `mount` lane;
  //    in `quadruped_creature`, allow body parts to be reskinned as character!).
  //    Riders parented under `mountRoot` (`riderRoots`) are excluded from `mount` unless their own bone/name matches `MOUNT_WORD_RE`.
  const onMountSubtree = isBoneInMountSubtree(doc, primaryBone, coreBones.mountRoot, riderRoots);
  const insideRiderSubtree = [...riderRoots].some((r) => isDescendantOf(doc, primaryBone, r));
  const ownOrImmediateMountName = [base, ...slotNames, ...(insideRiderSubtree ? [doc.bones[primaryBone]?.name ?? ''] : boneChainNames)].some((n) => MOUNT_WORD_RE.test(n));
  if (
    archetype !== 'quadruped_creature'
    && (
      onMountSubtree
      || ownOrImmediateMountName
      || [base, ...slotNames].some((n) => /_m\d*$/iu.test(n))
    )
  ) {
    return {
      kind: 'mount',
      anatomyRole: 'mount',
      label: 'MOUNT',
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  // 4. Summoned avatars / companion beasts (`kl_*` giant summoned skeleton on `502魔神司马懿`, `Yniao_*` / `niao2` companion birds on `211祝融`)
  //    and Skull props (`kulou` — NEVER misclassify `ku` as `PANTS` or dump 34 demon bones into the human character sheet!).
  if (allNames.some((n) => SKULL_OR_SUMMON_SUBTREE_RE.test(n))) {
    return {
      kind: 'effect',
      anatomyRole: 'effect',
      label: 'EFFECT',
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(SKULL_OR_BONE_RE)) {
    return {
      kind: 'ornament',
      anatomyRole: 'ornament',
      label: 'ORNAMENT',
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  // 4b. Dedicated quadruped / bird creature taxonomy (`一级马`, `212肥鸡`, mounts exported standalone)
  //     before humanoid garment/limb heuristics.
  if (archetype === 'quadruped_creature') {
    if (matchesOwn(/weiba|(?<![a-z])wei\d*$|tail/iu)) {
      return {
        kind: 'body',
        anatomyRole: 'tail',
        label: withSwitch('TAIL'),
        isCoreAnatomy: false,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    if (matchesOwn(/chibang|wing/iu)) {
      return {
        kind: 'body',
        anatomyRole: 'wing',
        label: withSwitch(`${sidePrefix}WING`),
        isCoreAnatomy: false,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    if (matchesOwn(/zong|mane/iu)) {
      return {
        kind: 'body',
        anatomyRole: 'back_hair',
        label: withSwitch('MANE'),
        isCoreAnatomy: false,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    if (matchesOwn(/jiang|sheng|peishi|reins|xian\d*$/iu)) {
      return {
        kind: 'ornament',
        anatomyRole: 'ornament',
        label: withSwitch('REINS'),
        isCoreAnatomy: false,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    if (matchesOwn(/maan|an\d*$|saddle|dianbu/iu)) {
      return {
        kind: 'body',
        anatomyRole: 'torso',
        label: withSwitch('SADDLE'),
        isCoreAnatomy: false,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    if (matchesOwn(/bozi|jing|neck/iu)) {
      return {
        kind: 'body',
        anatomyRole: 'collar',
        label: withSwitch('NECK'),
        isCoreAnatomy: true,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    if (matchesOwn(/matou|horse_?head|jizui|zui|tou|head/iu) || primaryBone === coreBones.head) {
      return {
        kind: 'head',
        anatomyRole: 'head',
        label: withSwitch(matchesOwn(/matou|horse_?head/iu) ? 'HORSE HEAD' : 'HEAD'),
        isCoreAnatomy: true,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    if (matchesOwn(/qian.*(?:tui|jiao|ti)|qq.*(?:tui|jiao|ti)|qti|f_leg/iu)) {
      return {
        kind: 'body',
        anatomyRole: side === 'left' ? 'l_forearm' : 'r_forearm',
        label: withSwitch(`${sidePrefix}F-LEG`),
        isCoreAnatomy: true,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    if (matchesOwn(/hou.*(?:tui|jiao|ti)|hq.*(?:tui|jiao|ti)|hti|h_leg/iu)) {
      return {
        kind: 'body',
        anatomyRole: side === 'left' ? 'l_shin' : 'r_shin',
        label: withSwitch(`${sidePrefix}H-LEG`),
        isCoreAnatomy: true,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    if (matchesOwn(/(?:^|[_/\d-])(?:ti\d*|hoof|zhua(?:_[lr])?\d*|jiao\d*)(?:$|_)/iu) || matchesOwn(FOOT_RE)) {
      return {
        kind: 'limb',
        anatomyRole: side === 'left' ? 'l_foot' : 'r_foot',
        label: withSwitch(matchesOwn(/zhua/iu) ? `${sidePrefix}FOOT` : `${sidePrefix}HOOF`),
        isCoreAnatomy: true,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    if (matchesOwn(/mao\d*$/iu)) {
      return {
        kind: 'body',
        anatomyRole: 'front_hair',
        label: 'HAIR',
        isCoreAnatomy: false,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    return {
      kind: 'body',
      anatomyRole: 'torso',
      label: withSwitch('BODY'),
      isCoreAnatomy: true,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  // 5. Shoulder armor guard BEFORE weapon check (`bk_leftjian3`, `youjian`, `jianjia` => `肩` shoulder, NOT `剑` sword!).
  const onHeadSubtree = isDescendantOf(doc, primaryBone, coreBones.head);
  const onLeftArmSubtree = isDescendantOf(doc, primaryBone, coreBones.lUpperArm)
    || isDescendantOf(doc, primaryBone, coreBones.lForearm)
    || isDescendantOf(doc, primaryBone, coreBones.lHand);
  const onRightArmSubtree = isDescendantOf(doc, primaryBone, coreBones.rUpperArm)
    || isDescendantOf(doc, primaryBone, coreBones.rForearm)
    || isDescendantOf(doc, primaryBone, coreBones.rHand);
  const onHandSubtree = isDescendantOf(doc, primaryBone, coreBones.lHand)
    || isDescendantOf(doc, primaryBone, coreBones.rHand)
    || isDescendantOf(doc, primaryBone, coreBones.lForearm)
    || isDescendantOf(doc, primaryBone, coreBones.rForearm);
  const isDirectRigidHandChild = (
    (coreBones.lHand !== undefined && doc.bones[primaryBone]?.parent === coreBones.lHand)
    || (coreBones.rHand !== undefined && doc.bones[primaryBone]?.parent === coreBones.rHand)
  ) && !doc.bones.some((b) => b.parent === primaryBone);
  const isShoulderToken = matchesOwn(SHOULDER_COMPOUND_RE) || matchesOwn(/jianjia|hujian|shoulder|pauldron/iu);
  if (isShoulderToken && !isDirectRigidHandChild && primaryBone !== coreBones.lHand && primaryBone !== coreBones.rHand) {
    const shldrSide = onLeftArmSubtree ? 'L ' : onRightArmSubtree ? 'R ' : sidePrefix;
    if (ny > 0.58 && !onLeftArmSubtree && !onRightArmSubtree) {
      return {
        kind: 'body',
        anatomyRole: 'skirt',
        label: withSwitch(`${shldrSide}HIP GUARD`),
        isCoreAnatomy: false,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    return {
      kind: 'body',
      anatomyRole: 'shoulder_armor',
      label: withSwitch(`${shldrSide}SHLDR`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  // 6. Weapon check (guarded against `mao` = hat/hair/fur on head/chest subtree, and `jian` = shoulder!).
  const isExplicitBodyOrLimbName = matchesOwn(EXPLICIT_NON_WEAPON_PART_RE)
    || matchesOwn(HAND_RE)
    || matchesOwn(FOREARM_RE)
    || matchesOwn(UPPER_ARM_RE)
    || matchesOwn(HEAD_BONE_RE)
    || matchesOwn(FOOT_RE)
    || matchesOwn(SHIN_RE)
    || matchesOwn(THIGH_RE);
  const slotBoneStems = (
    !onHeadSubtree
    && !isShoulderToken
    && !isExplicitBodyOrLimbName
    && primaryBone !== coreBones.lHand
    && primaryBone !== coreBones.rHand
  )
    ? attachmentUses.map((u) => doc.bones[doc.slots[u.slotIndex]?.bone ?? -1]?.name).flatMap(tokenize).map(stripDigits)
    : [];
  const isHeldChainOrTalisman = (
    onHandSubtree
    && primaryBone !== coreBones.lHand
    && primaryBone !== coreBones.rHand
    && matchesAny(/liantiao|tielian|tiehuan|zheng/iu)
  ) || (
    isDirectRigidHandChild
    && !isExplicitBodyOrLimbName
    && !onHeadSubtree
  );
  const hasWeaponStem = [...ownStems].some((stem) => {
    if (!WHOLE_WEAPON_WORDS.has(stem)) return false;
    if (stem === 'mao' && (onHeadSubtree || ny < 0.35 || !onHandSubtree)) return false;
    if (stem === 'jian' && isShoulderToken && !onHandSubtree) return false;
    return true;
  })
    || matchesOwn(/wuqibing|tieqiu|tielian|jiandao|jiubei|shanzi|fuchen|fazhang/iu)
    || slotBoneStems.some((stem) => EXPLICIT_WEAPON_BONE_STEMS.has(stem))
    || isHeldChainOrTalisman;
  if (hasWeaponStem) {
    return {
      kind: 'weapon',
      anatomyRole: 'weapon',
      label: 'WEAPON',
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  // 7. Head / Helmet / Face expression swaps / Hair / Earrings & Head ornaments.
  if (matchesOwn(/toukui|helmet|hat|maozi|guan\d*$|toushi|tuoshi|tou_long|longtou|^chi\d*$/iu) && !(primaryBone === coreBones.head && /^toushi\d*$/iu.test(lower))) {
    return {
      kind: 'body',
      anatomyRole: 'front_hair',
      label: withSwitch('HELMET'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (
    (
      matchesOwn(/maomao|maoling|houmao|lingzi|weijin|collar|scarf|toujing/iu)
      && !matchesOwn(/houdai|qiandai|piaodai/iu)
      && ny < 0.60
    )
    || (matchesOwn(/yijing|qianjing|houjing/iu) && ny < 0.56)
    || (
      !onHeadSubtree
      && matchesOwn(/^mao\d*$/iu)
      && ny < 0.56
      && (
        primaryBone === coreBones.chest
        || primaryBone === coreBones.torso
        || primaryBone === coreBones.neck
        || doc.bones[primaryBone]?.parent === coreBones.chest
      )
    )
  ) {
    return {
      kind: 'body',
      anatomyRole: 'collar',
      label: withSwitch('COLLAR'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(/yijing|qianjing|houjing/iu) && ny >= 0.56) {
    const hemLabel = matchesOwn(/qianjing/iu) ? 'FRONT HEM' : matchesOwn(/houjing/iu) ? 'BK SKIRT' : `${sidePrefix}SKIRT`;
    return {
      kind: 'body',
      anatomyRole: 'skirt',
      label: withSwitch(hemLabel),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  const hasHeadSlotName = slotNames.some((s) => HEAD_BONE_RE.test(s) && !HEAD_EXCLUDE_COMPOUND_RE.test(s));
  const isExplicitFaceFeature = matchesOwn(EXPLICIT_FACE_FEATURE_RE);
  const isBqNonIdle = /^(?:bq|xbq)_/iu.test(base) && !/idle/iu.test(base);
  const isExpressionOverlay = (
    (matchesOwn(UNAMBIGUOUS_EXPRESSION_RE) || isBqNonIdle)
    && (!hasHeadSlotName || isBqNonIdle)
  ) || (
    matchesOwn(EXPRESSION_SWAP_RE)
    && (onHeadSubtree || ny < 0.52)
    && !hasHeadSlotName
  );
  if (isExplicitFaceFeature || isExpressionOverlay) {
    return {
      kind: 'limb',
      anatomyRole: 'face_swap',
      label: withSwitch('FACE'),
      isCoreAnatomy: true,
      switchGroup: `slot:${primarySlot ? slotIndices[0] : 0}:face`,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (
    matchesOwn(/erdai|erhuan|touerhuan|erzhui|ershi|earring|sansha\d*$/iu)
    || (onHeadSubtree && boneChainNames.some((n) => /erhuan|touerhuan|erzhui|erdai/iu.test(n)))
  ) {
    const earSide = detectSideFromStrings([...slotNames, ...boneChainNames, base]);
    const earPrefix = earSide === 'left' ? 'L ' : earSide === 'right' ? 'R ' : '';
    const isHairVeil = matchesOwn(/sansha/iu);
    const isOnHeadZone = onHeadSubtree || ny <= 0.48;
    return {
      kind: 'ornament',
      anatomyRole: 'ornament',
      label: isHairVeil ? 'HAIR VEIL' : withSwitch(isOnHeadZone ? `${earPrefix}EARRING` : `${earPrefix}ORNAMENT`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(/huzi|beard|mustache/iu) && !HEAD_BONE_RE.test(lower) && !HEAD_BONE_RE.test(stripRigPrefix(lower))) {
    return {
      kind: 'limb',
      anatomyRole: 'ornament',
      label: withSwitch('BEARD'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(/erduo|fagu|zanzi|fazan/iu) && (onHeadSubtree || ny < 0.52)) {
    return {
      kind: 'body',
      anatomyRole: 'front_hair',
      label: withSwitch('HAIR'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  const isHeadBoneToushi = primaryBone === coreBones.head && /^toushi\d*$/iu.test(lower);
  if (
    (
      (HEAD_BONE_RE.test(lower) && !HEAD_EXCLUDE_COMPOUND_RE.test(lower))
      || (HEAD_BONE_RE.test(stripRigPrefix(lower)) && !HEAD_EXCLUDE_COMPOUND_RE.test(stripRigPrefix(lower)))
      || slotNames.some((s) => HEAD_BONE_RE.test(s) && !HEAD_EXCLUDE_COMPOUND_RE.test(s) && !/huzi|beard|erhuan|erdai|erzhui|fa\d|toufa|binfa|fahou|toukui|tou_long|touguan|touding|fagu|zanzi|fazan|maoshi|mawei|erduo|liuhai|rongmao|toudaizi|wuguan|biaoqing|liantiao/iu.test(lower))
      || (primaryBone === coreBones.head && /^(?:daiji\d*|a_daiji\d*|bq_(?:z|ce|bk|b)?idle\d*|banbiyan\d*|f_banbiyan\d*|00bu_0\d*|bu_0\d*|toushi\d*)$/iu.test(lower))
      || /^bq_(?:z|ce|bk|b)?idle\d*$/iu.test(lower)
    )
    && (!HEAD_EXCLUDE_COMPOUND_RE.test(lower) || isHeadBoneToushi)
    && ny < 0.62
  ) {
    return {
      kind: 'head',
      anatomyRole: 'head',
      label: withSwitch('HEAD'),
      isCoreAnatomy: true,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (
    matchesOwn(/houfa|fahou|fawei|back[_-]?hair|mawei|bianzi|changfa/iu)
    || (matchesOwn(/toufa|tuofa|binfa|toufadi|fasheng|toulh|erfa|tf\d+|fa\d+|hair/iu) && slotIndices[0] <= Math.floor(doc.slots.length * 0.25))
  ) {
    return {
      kind: 'body',
      anatomyRole: 'back_hair',
      label: withSwitch('BACK HAIR'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (
    matchesOwn(/toufa|tuofa|binfa|toufadi|fasheng|toulh|erfa|yumao|qianfa|liuhai|tf\d+|fa\d*|hair/iu)
    && (onHeadSubtree || !/^fa$/iu.test(lower) || ny < 0.45)
  ) {
    return {
      kind: 'body',
      anatomyRole: 'front_hair',
      label: withSwitch('HAIR'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  // Any non-head child chain mounted strictly under `coreBones.head` (or directly on `coreBones.head`
  // without an explicit torso/limb token) is hair/head ornament — never an arm, torso, or leg!
  if (
    onHeadSubtree
    && (
      primaryBone !== coreBones.head
      || (
        ny < 0.50
        && !matchesOwn(TORSO_BONE_RE)
        && !matchesOwn(CHEST_BONE_RE)
        && !matchesOwn(HAND_RE)
        && !matchesOwn(UPPER_ARM_RE)
        && !matchesOwn(FOREARM_RE)
        && !matchesOwn(THIGH_RE)
        && !matchesOwn(SHIN_RE)
        && !matchesOwn(FOOT_RE)
      )
    )
  ) {
    const isRearSlot = slotIndices[0] <= Math.floor(doc.slots.length * 0.25);
    return {
      kind: 'body',
      anatomyRole: isRearSlot ? 'back_hair' : 'front_hair',
      label: withSwitch(isRearSlot ? 'BACK HAIR' : 'HAIR'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  // 8. Upper limbs: check BRACER before FOREARM/HAND; verify arm subtree (or mesh arm weights) before classifying
  //    `xiu`/`xiaobi` as sleeves/forearms so pelvis skirts lazily named `youxiu4`/`9`/`10`, `zuoxiaobi7`/`10`,
  //    `a_xiuzidi`, `youxiu3` fall through to lower-body garment roles (`SKIRT`/`RIBBON`).
  const hasAnyCoreArm = coreBones.lUpperArm !== undefined || coreBones.rUpperArm !== undefined
    || coreBones.lForearm !== undefined || coreBones.rForearm !== undefined
    || coreBones.lHand !== undefined || coreBones.rHand !== undefined;
  let meshLArmWeight = 0;
  let meshRArmWeight = 0;
  let meshArmWeightShare = 0;
  if (!onLeftArmSubtree && !onRightArmSubtree && hasAnyCoreArm && doc.skins[0]) {
    let totalW = 0;
    for (const use of liveUses.length ? liveUses : attachmentUses) {
      const grp = doc.skins[0].slots.find((g) => g.slot === use.slotIndex);
      const ent = grp?.entries.find((e) => attachmentPath(doc, e.key, e.attachment) === regionName);
      const att = ent?.attachment;
      if (!att || att.type !== 'mesh' || !att.vertices.weighted) continue;
      for (const pv of att.vertices.perVertex) {
        for (const [bIdx, , , w] of pv) {
          if (w <= 1e-4) continue;
          totalW += w;
          if (isDescendantOf(doc, bIdx, coreBones.lUpperArm) || isDescendantOf(doc, bIdx, coreBones.lForearm)) {
            meshLArmWeight += w;
          } else if (isDescendantOf(doc, bIdx, coreBones.rUpperArm) || isDescendantOf(doc, bIdx, coreBones.rForearm)) {
            meshRArmWeight += w;
          }
        }
      }
    }
    if (totalW > 0) meshArmWeightShare = (meshLArmWeight + meshRArmWeight) / totalW;
  }
  const onAnyArmTopology = onLeftArmSubtree || onRightArmSubtree || meshArmWeightShare >= 0.25;
  const resolveArmSide = (): 'left' | 'right' => {
    if (onLeftArmSubtree && !onRightArmSubtree) return 'left';
    if (onRightArmSubtree && !onLeftArmSubtree) return 'right';
    if (meshLArmWeight > meshRArmWeight && meshArmWeightShare >= 0.25) return 'left';
    if (meshRArmWeight > meshLArmWeight && meshArmWeightShare >= 0.25) return 'right';
    return side === 'left' ? 'left' : side === 'right' ? 'right' : (nx < 0 ? 'right' : 'left');
  };
  if (matchesOwn(BRACER_RE)) {
    const armSide = side === 'left' ? 'L ' : side === 'right' ? 'R ' : (resolveArmSide() === 'left' ? 'L ' : 'R ');
    return {
      kind: 'body',
      anatomyRole: 'bracer',
      label: withSwitch(`${armSide}BRACER`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(/xiuzi|yixiu|xiu\d*$|sleeve/iu) && (!hasAnyCoreArm || onAnyArmTopology)) {
    const isL = resolveArmSide() === 'left';
    return {
      kind: 'body',
      anatomyRole: isL ? 'l_sleeve' : 'r_sleeve',
      label: withSwitch(`${isL ? 'L ' : 'R '}SLEEVE`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(FOREARM_RE) && !matchesOwn(HAND_RE) && (!hasAnyCoreArm || onAnyArmTopology)) {
    const isL = resolveArmSide() === 'left';
    const isWideSleeve = isWideHangingSleeveGeometry(part, doc, world, coreBones, bounds, spanX, spanY, isL);
    return {
      kind: 'body',
      anatomyRole: isWideSleeve ? (isL ? 'l_sleeve' : 'r_sleeve') : (isL ? 'l_forearm' : 'r_forearm'),
      label: withSwitch(`${isL ? 'L ' : 'R '}${isWideSleeve ? 'SLEEVE' : 'FOREARM'}`),
      isCoreAnatomy: !isWideSleeve,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if ((matchesOwn(HAND_RE) || primaryBone === coreBones.lHand || primaryBone === coreBones.rHand) && (!/jian|jia/iu.test(lower) || /shoukuijia/iu.test(lower)) && ny < 0.86) {
    const isL = primaryBone === coreBones.lHand
      || (primaryBone !== coreBones.rHand && resolveArmSide() === 'left');
    return {
      kind: 'limb',
      anatomyRole: isL ? 'l_hand' : 'r_hand',
      label: withSwitch(`${isL ? 'L ' : 'R '}HAND`),
      isCoreAnatomy: true,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (primaryBone === coreBones.lForearm || primaryBone === coreBones.rForearm) {
    const isL = primaryBone === coreBones.lForearm;
    const isWideSleeve = isWideHangingSleeveGeometry(part, doc, world, coreBones, bounds, spanX, spanY, isL);
    return {
      kind: 'body',
      anatomyRole: isWideSleeve ? (isL ? 'l_sleeve' : 'r_sleeve') : (isL ? 'l_forearm' : 'r_forearm'),
      label: withSwitch(isWideSleeve ? `${isL ? 'L ' : 'R '}SLEEVE` : `${isL ? 'L ' : 'R '}FOREARM`),
      isCoreAnatomy: !isWideSleeve,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(UPPER_ARM_RE) || primaryBone === coreBones.lUpperArm || primaryBone === coreBones.rUpperArm) {
    const isL = primaryBone === coreBones.lUpperArm || (primaryBone !== coreBones.rUpperArm && resolveArmSide() === 'left');
    return {
      kind: 'body',
      anatomyRole: isL ? 'l_upper_arm' : 'r_upper_arm',
      label: withSwitch(`${isL ? 'L ' : 'R '}UP-ARM`),
      isCoreAnatomy: true,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  // 9. Lower limbs & Armor plates (`tuijia`, `xiongjia`/`xiojia`, `yaojia`, `xiajia`, `houjia`, `pijia`, `jia`).
  if (matchesOwn(/(?:xiongjia|xiojia)[a-z\d]*$/iu)) {
    return {
      kind: 'body',
      anatomyRole: 'chest_armor',
      label: withSwitch('CHEST ARMOR'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(/(?:yaojia|xiajia|houjia|youpijia|zuopijia|pijia|dangjia)[a-z\d]*$/iu) || (matchesOwn(/(?:^|[_/])(?:you|zuo)jia\d*$/iu) && ny >= 0.45 && !onLeftArmSubtree && !onRightArmSubtree)) {
    return {
      kind: 'body',
      anatomyRole: 'skirt',
      label: withSwitch(`${sidePrefix}HIP GUARD`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(/(?:tuijia|hujia)[a-z\d]*$/iu)) {
    return {
      kind: 'body',
      anatomyRole: ny > 0.52 ? 'leg_armor' : 'chest_armor',
      label: withSwitch(ny > 0.52 ? `${sidePrefix}LEG ARMOR` : 'CHEST ARMOR'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(/(?:^|[_/])jia\d*$/iu)) {
    return {
      kind: 'body',
      anatomyRole: ny > 0.55 ? 'leg_armor' : 'chest_armor',
      label: withSwitch(`${sidePrefix}ARMOR`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(/sanjiaoku|neiku|briefs|pelvis/iu)) {
    return {
      kind: 'body',
      anatomyRole: 'torso',
      label: withSwitch('WAIST'),
      isCoreAnatomy: true,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  const onLeftLegSubtree = isDescendantOf(doc, primaryBone, coreBones.lThigh)
    || isDescendantOf(doc, primaryBone, coreBones.lShin)
    || isDescendantOf(doc, primaryBone, coreBones.lFoot);
  const onRightLegSubtree = isDescendantOf(doc, primaryBone, coreBones.rThigh)
    || isDescendantOf(doc, primaryBone, coreBones.rShin)
    || isDescendantOf(doc, primaryBone, coreBones.rFoot);
  const resolveLegSide = (): 'left' | 'right' => {
    if (onLeftLegSubtree && !onRightLegSubtree) return 'left';
    if (onRightLegSubtree && !onLeftLegSubtree) return 'right';
    return side === 'left' ? 'left' : side === 'right' ? 'right' : (nx < 0 ? 'right' : 'left');
  };

  if ((matchesOwn(SHIN_RE) || primaryBone === coreBones.lShin || primaryBone === coreBones.rShin) && !matchesOwn(FOOT_RE)) {
    const isL = primaryBone === coreBones.lShin || (primaryBone !== coreBones.rShin && resolveLegSide() === 'left');
    return {
      kind: 'body',
      anatomyRole: isL ? 'l_shin' : 'r_shin',
      label: withSwitch(`${isL ? 'L ' : 'R '}SHIN`),
      isCoreAnatomy: true,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(FOOT_RE) || primaryBone === coreBones.lFoot || primaryBone === coreBones.rFoot) {
    const isL = primaryBone === coreBones.lFoot || (primaryBone !== coreBones.rFoot && resolveLegSide() === 'left');
    // Check if there is a child bone strictly below `primaryBone` carrying another foot/shoe attachment (e.g. `217双刀兵` `zuojiao` shin -> child `jiao1` shoe):
    const hasLowerChildFoot = doc.slots.some((s) => (
      s.bone !== primaryBone
      && s.bone > 0
      && isDescendantOf(doc, s.bone, primaryBone)
      && FOOT_RE.test(s.name ?? '')
    ));
    if (hasLowerChildFoot || ny < 0.62) {
      return {
        kind: 'body',
        anatomyRole: isL ? 'l_shin' : 'r_shin',
        label: withSwitch(`${isL ? 'L ' : 'R '}SHIN`),
        isCoreAnatomy: true,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    return {
      kind: 'limb',
      anatomyRole: isL ? 'l_foot' : 'r_foot',
      label: withSwitch(`${isL ? 'L ' : 'R '}FOOT`),
      isCoreAnatomy: true,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (
    matchesOwn(THIGH_RE)
    || matchesOwn(/(?:^|[_/])(?:zuo|zou|you|z|y|l|r)?tui\d*$/iu)
    || matchesOwn(/(?:^|[_/])(?:kuzi|kuz|kuy)\d*$/iu)
    || primaryBone === coreBones.lThigh
    || primaryBone === coreBones.rThigh
  ) {
    const isL = primaryBone === coreBones.lThigh || (primaryBone !== coreBones.rThigh && resolveLegSide() === 'left');
    return {
      kind: 'body',
      anatomyRole: isL ? 'l_thigh' : 'r_thigh',
      label: withSwitch(`${isL ? 'L ' : 'R '}THIGH`),
      isCoreAnatomy: true,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  // 10. Flowing garments, Belts, Ornaments & Torso (`wing`, `cape`, `tail`, `ribbon`, `skirt`, `belt`, `torso`).
  if (matchesAny(/chibang|wing/iu)) {
    return {
      kind: 'body',
      anatomyRole: 'wing',
      label: withSwitch(`${sidePrefix}WING`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesAny(/pifeng|doupeng|pibai|cape|cloak/iu)) {
    return {
      kind: 'body',
      anatomyRole: 'cape',
      label: withSwitch('CAPE'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(/yaozhui|yaoshi|zhuizi|qianshi|kuabao|lingdang|hudiejie|hudeijie|liantiao/iu)) {
    return {
      kind: 'ornament',
      anatomyRole: 'ornament',
      label: withSwitch('ORNAMENT'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(/lingjian/iu)) {
    if (ny < 0.56) {
      return {
        kind: 'body',
        anatomyRole: 'collar',
        label: withSwitch('COLLAR'),
        isCoreAnatomy: false,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    return {
      kind: 'body',
      anatomyRole: 'skirt',
      label: withSwitch(`${sidePrefix}SKIRT`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(/yaodai|yaidai|yaofeng|yaobu|belt|^yao\d*$/iu)) {
    return {
      kind: 'body',
      anatomyRole: 'torso',
      label: withSwitch('BELT'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesOwn(/weiba|tail/iu) || matchesAny(/^(?:weiba|tail)\d*$/iu)) {
    return {
      kind: 'body',
      anatomyRole: 'tail',
      label: withSwitch('TAIL'),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (
    matchesOwn(/piaodai|zhopiaodai|zuiopiao|zuopiao|youpiao|shidai|yidai|houdai|qiandai|daizi|diaosheng|(?<![a-z])sheng\d*$|ribbon|sash|fudai|(?<!fa)wei\d*$/iu)
    || matchesOwn(/^dai\d*$/iu)
    || (!onHeadSubtree && ny >= 0.45 && boneChainNames.some((n) => /(?:^|[_/\d-])(?:toufa|mawei|bianzi|piaodai|shidai|yidai|houdai|daizi)(?:$|[_/\d-])/iu.test(n)))
  ) {
    return {
      kind: 'body',
      anatomyRole: 'ribbon',
      label: withSwitch(`${sidePrefix}RIBBON`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (
    matchesAny(/xiabai|xiaba|houbai|yibai|daba|qunbai|qunzi|qunhou|qunzhi|(?:^|[_/\d-]|zheng|bei|qian|hou|zuo|you)qun[a-z\d_]*|skirt|hem|dangbu|dang\d*$|qiandang|qdang|qiandanag|zhongdangbu|dudoubu|tunbu|^tun\d*$|^kua\d*$|houyi|youbu|zuobu|^bu\d*$/iu)
    && ny >= 0.42
  ) {
    const isFrontCenter = matchesOwn(/^(?:dang|dangbu|qiandang|qdang|qiandanag|zhongdangbu|dudoubu|xiabai_zhong)\d*$/iu);
    return {
      kind: 'body',
      anatomyRole: 'skirt',
      label: withSwitch(isFrontCenter ? 'FRONT HEM' : `${sidePrefix}SKIRT`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (matchesAny(/shenti|shengti|shangsheng|shangshen|xiashen|shangyi|gaiyi|houyifu|shenzi|qugan|xiong|bozi|(?:^|[_/\d-]|[zbc])shen\d*$|yifu|^yi\d*$|torso|chest|body|robe|coat/iu)) {
    if (/^yi\d+$/iu.test(stripRigPrefix(lower)) && ny >= 0.54) {
      return {
        kind: 'body',
        anatomyRole: 'skirt',
        label: withSwitch(`${sidePrefix}SKIRT`),
        isCoreAnatomy: false,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    return {
      kind: 'body',
      anatomyRole: 'torso',
      label: withSwitch('TORSO'),
      isCoreAnatomy: true,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }

  // 10b. Topological arm / leg subtree inheritance BEFORE blind `ny` coordinate fallback!
  //      Prevents sleeves, gauntlets, or pauldrons hanging near waist level from ever becoming `SKIRT` or `LEG/HEM`!
  if (onLeftArmSubtree || onRightArmSubtree) {
    const isL = onLeftArmSubtree && !onRightArmSubtree;
    const armPfx = isL ? 'L ' : 'R ';
    if (isDescendantOf(doc, primaryBone, isL ? coreBones.lForearm : coreBones.rForearm)) {
      return {
        kind: 'body',
        anatomyRole: isL ? 'l_sleeve' : 'r_sleeve',
        label: withSwitch(`${armPfx}SLEEVE`),
        isCoreAnatomy: false,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    return {
      kind: 'body',
      anatomyRole: isL ? 'l_upper_arm' : 'r_upper_arm',
      label: withSwitch(ny < 0.44 ? `${armPfx}SHLDR` : `${armPfx}UP-ARM`),
      isCoreAnatomy: ny >= 0.44,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (onLeftLegSubtree || onRightLegSubtree) {
    const isL = onLeftLegSubtree && !onRightLegSubtree;
    const legPfx = isL ? 'L ' : 'R ';
    if (isDescendantOf(doc, primaryBone, isL ? coreBones.lShin : coreBones.rShin)) {
      return {
        kind: 'body',
        anatomyRole: isL ? 'l_shin' : 'r_shin',
        label: withSwitch(`${legPfx}SHIN`),
        isCoreAnatomy: true,
        ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
        ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
      };
    }
    return {
      kind: 'body',
      anatomyRole: isL ? 'l_thigh' : 'r_thigh',
      label: withSwitch(`${legPfx}THIGH`),
      isCoreAnatomy: true,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  // 11. Spatial coordinate fallback for truly opaque numbered names (`00z_12`, `tuceng_5`, etc.).
  if (ny < 0.28) {
    return {
      kind: 'body',
      anatomyRole: onHeadSubtree ? 'front_hair' : 'torso',
      label: withSwitch(onHeadSubtree ? 'HAIR' : `${sidePrefix}ORNAMENT`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (ny < 0.58) {
    return {
      kind: 'body',
      anatomyRole: side ? 'chest_armor' : 'torso',
      label: withSwitch(side ? `${sidePrefix}ARMOR` : 'TORSO'),
      isCoreAnatomy: !side,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  if (ny < 0.84) {
    return {
      kind: 'body',
      anatomyRole: 'skirt',
      label: withSwitch(`${sidePrefix}SKIRT`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  const isOversizedForFoot = bounds !== undefined && (bounds.width > spanX * 0.24 || bounds.height > spanY * 0.22);
  const hasExplicitFeet = coreBones.lFoot !== undefined && coreBones.rFoot !== undefined;
  if (isOversizedForFoot || Math.abs(nx) > 0.38 || hasExplicitFeet) {
    return {
      kind: 'body',
      anatomyRole: 'skirt',
      label: withSwitch(`${sidePrefix}SKIRT`),
      isCoreAnatomy: false,
      ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
      ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
    };
  }
  const footIsLeft = side === 'left' || (side !== 'right' && nx >= 0);
  return {
    kind: 'limb',
    anatomyRole: footIsLeft ? 'l_foot' : 'r_foot',
    label: withSwitch(`${footIsLeft ? 'L ' : 'R '}FOOT`),
    isCoreAnatomy: true,
    ...(sharedAdditiveGlow ? { sharedAdditiveGlow } : {}),
    ...(sharedAtlasAliasOf ? { sharedAtlasAliasOf } : {}),
  };
}

function detectCalibratedSoftChains(
  doc: SkelDoc,
  world: readonly BoneWorld[],
  coreBones: TemplateCoreBones,
  partRoles: Readonly<Record<string, TemplatePartRoleEntry>>,
  centerX: number,
  halfSpanX: number,
): TemplateSoftChain[] {
  const defaultSkin = doc.skins[0];
  if (!defaultSkin || doc.bones.length < 2) return [];

  const children: number[][] = Array.from({ length: doc.bones.length }, () => []);
  doc.bones.forEach((b, idx) => {
    if (b.parent >= 0 && b.parent < doc.bones.length) children[b.parent].push(idx);
  });

  // Mark EVERY core limb/head/hand/foot/weapon/mount/effect anchor bone and propagate up so NO limb, bird leg,
  // floating skull, or weapon chain can EVER be misclassified as a soft cloth chain (`502司马懿` / `211祝融` fix!).
  const anchorBones = new Set<number>();
  for (const key of [
    'head', 'lUpperArm', 'lForearm', 'lHand', 'rUpperArm', 'rForearm', 'rHand',
    'lThigh', 'lShin', 'lFoot', 'rThigh', 'rShin', 'rFoot',
  ] as const) {
    const b = coreBones[key];
    if (b !== undefined && b >= 0) anchorBones.add(b);
  }
  for (const group of defaultSkin.slots) {
    const slotBone = doc.slots[group.slot]?.bone ?? -1;
    if (slotBone < 0 || slotBone >= doc.bones.length) continue;
    for (const entry of group.entries) {
      const att = entry.attachment;
      if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
      const rName = attachmentPath(doc, entry.key, att);
      const role = rName ? partRoles[rName] : undefined;
      if (!role) continue;
      if (
        role.kind === 'head'
        || role.kind === 'limb'
        || role.kind === 'weapon'
        || role.kind === 'mount'
        || role.kind === 'effect'
        || role.anatomyRole === 'l_upper_arm'
        || role.anatomyRole === 'l_forearm'
        || role.anatomyRole === 'r_upper_arm'
        || role.anatomyRole === 'r_forearm'
        || role.anatomyRole === 'l_thigh'
        || role.anatomyRole === 'l_shin'
        || role.anatomyRole === 'r_thigh'
        || role.anatomyRole === 'r_shin'
      ) {
        anchorBones.add(slotBone);
      }
    }
  }

  const hasAnchorDesc = new Uint8Array(doc.bones.length);
  const visited = new Uint8Array(doc.bones.length);
  const markDesc = (b: number): boolean => {
    if (visited[b]) return hasAnchorDesc[b] === 1;
    visited[b] = 1;
    let hit = anchorBones.has(b);
    for (const c of children[b]) {
      if (markDesc(c)) hit = true;
    }
    hasAnchorDesc[b] = hit ? 1 : 0;
    return hit;
  };
  for (let i = 0; i < doc.bones.length; i += 1) markDesc(i);

  const chains: TemplateSoftChain[] = [];
  const seenRegion = new Set<string>();

  for (const group of defaultSkin.slots) {
    const slot = doc.slots[group.slot];
    if (!slot) continue;
    for (const entry of group.entries) {
      const att = entry.attachment;
      if (att.type !== 'mesh' || !att.vertices.weighted) continue;
      const regionName = attachmentPath(doc, entry.key, att);
      if (!regionName || seenRegion.has(regionName)) continue;
      const role = partRoles[regionName];
      if (!role || role.isUnused || role.kind !== 'body') continue;
      // Allow genuine soft garment / hair / wide hanging sleeve / hanging hip-tasset roles.
      if (!['back_hair', 'front_hair', 'cape', 'skirt', 'ribbon', 'l_sleeve', 'r_sleeve', 'leg_armor', 'torso'].includes(role.anatomyRole)) continue;
      if (role.anatomyRole === 'torso' && !/xiabai|qun|pifeng|piaodai|dai|hem|sash|cape/iu.test(regionName)) continue;

      const extracted = extractMeshBoneChain(doc, att as SkelMesh, world, hasAnchorDesc);
      if (!extracted) continue;
      const { bones } = extracted;
      const tipBone = bones[bones.length - 1];
      if (hasAnchorDesc[tipBone]) continue;
      if (bones.some((b) => isDescendantOf(doc, b, coreBones.mountRoot))) continue;

      // Require >= 2 free non-core, non-anchor bones in the chain (or >= 3 for hanging waist/hip tassets off leg bones).
      const freeBones = bones.filter((b) => !hasAnchorDesc[b] && !isProtectedCoreLimbOrSpineSubtree(b, coreBones));
      if (freeBones.length < 2) continue;
      if (role.anatomyRole === 'leg_armor') {
        const onLegSubtree = freeBones.some((b) => (
          isDescendantOf(doc, b, coreBones.lThigh) || isDescendantOf(doc, b, coreBones.rThigh)
          || isDescendantOf(doc, b, coreBones.lShin) || isDescendantOf(doc, b, coreBones.rShin)
        ));
        if (onLegSubtree || freeBones.length < 3) continue;
      }

      const rootParent = doc.bones[freeBones[0]]?.parent ?? -1;
      const attachedToCharacterBody = coreBones.pelvis === undefined
        || isDescendantOf(doc, freeBones[0], coreBones.pelvis)
        || isDescendantOf(doc, freeBones[0], coreBones.torso)
        || isDescendantOf(doc, freeBones[0], coreBones.chest)
        || isDescendantOf(doc, freeBones[0], coreBones.head)
        || isDescendantOf(doc, freeBones[0], coreBones.lUpperArm)
        || isDescendantOf(doc, freeBones[0], coreBones.rUpperArm)
        || isDescendantOf(doc, freeBones[0], coreBones.lForearm)
        || isDescendantOf(doc, freeBones[0], coreBones.rForearm)
        || rootParent === coreBones.pelvis
        || rootParent === coreBones.torso;
      if (!attachedToCharacterBody) continue;

      let kind: TemplateSoftChain['kind'] = 'cloth';
      if (role.anatomyRole === 'back_hair' || role.anatomyRole === 'front_hair' || isDescendantOf(doc, freeBones[0], coreBones.head) || isDescendantOf(doc, freeBones[0], coreBones.neck)) {
        kind = 'hair';
      } else if (role.anatomyRole === 'cape' || (role.anatomyRole !== 'l_sleeve' && role.anatomyRole !== 'r_sleeve' && coreBones.chest !== undefined && isDescendantOf(doc, freeBones[0], coreBones.chest) && !isDescendantOf(doc, freeBones[0], coreBones.head))) {
        kind = 'cape';
      }

      const rootW = world[bones[0]];
      const tipW = world[tipBone];
      const weightedX = ((rootW?.worldX ?? 0) + (tipW?.worldX ?? 0) * 2) / 3;
      const relX = (weightedX - centerX) / Math.max(12, halfSpanX);
      const side: TemplateSoftChain['side'] = relX < -0.15 ? 'left' : relX > 0.15 ? 'right' : 'center';

      seenRegion.add(regionName);
      chains.push({
        id: `chain_${group.slot}_${regionName}`,
        kind,
        side,
        bones,
        slotIndex: group.slot,
        regions: [regionName],
        enabled: true,
      });
    }
  }

  return chains;
}

function detectWeaponGroups(
  doc: SkelDoc,
  world: readonly BoneWorld[],
  partRoles: Readonly<Record<string, TemplatePartRoleEntry>>,
): TemplateWeaponGroup[] {
  const weaponRegions = new Set(
    Object.entries(partRoles)
      .filter(([, r]) => r.kind === 'weapon' && !r.isUnused)
      .map(([name]) => name),
  );
  if (!weaponRegions.size || !doc.skins[0]) return [];

  // Group weapon slots by their controlling grip bone (so multi-part weapons on the same weapon/hand bone subtree group cleanly!).
  const byGripBone = new Map<number, { slots: Set<number>; regions: Set<string> }>();
  for (const group of doc.skins[0].slots) {
    const slot = doc.slots[group.slot];
    if (!slot) continue;
    for (const entry of group.entries) {
      const att = entry.attachment;
      if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
      const rName = attachmentPath(doc, entry.key, att);
      if (!rName || !weaponRegions.has(rName)) continue;
      const gripBone = slot.bone;
      let bucket = byGripBone.get(gripBone);
      if (!bucket) {
        bucket = { slots: new Set(), regions: new Set() };
        byGripBone.set(gripBone, bucket);
      }
      bucket.slots.add(group.slot);
      bucket.regions.add(rName);
    }
  }

  const groups: TemplateWeaponGroup[] = [];
  let idx = 0;
  for (const [gripBone, bucket] of byGripBone) {
    idx += 1;
    const bw = world[gripBone] ?? world[0] ?? { a: 1, b: 0, c: 0, d: 1, worldX: 0, worldY: 0 };
    const axisAngleDeg = Math.round(Math.atan2(bw.c, bw.a) * RAD_DEG * 10) / 10;
    const boneName = doc.bones[gripBone]?.name ?? `bone_${gripBone}`;
    groups.push({
      id: `weapon_group_${idx}`,
      name: byGripBone.size > 1 ? `武器组 ${idx}（${boneName}）` : '主武器',
      slots: [...bucket.slots].sort((a, b) => a - b),
      regions: [...bucket.regions].sort(),
      gripBone,
      gripWorld: [Math.round(bw.worldX * 100) / 100, Math.round(bw.worldY * 100) / 100],
      axisAngleDeg,
    });
  }
  return groups;
}

/**
 * Builds a complete deterministic `TemplateRigProfile` from `template` + `doc` (plus optional VLM vision patch
 * and/or explicit user overrides from `template.custom`).
 */
export function buildTemplateRigProfile(input: {
  template: StaticTemplate;
  doc: SkelDoc;
  idleAnimation?: string;
  idleReferenceTime?: number;
  vlmPatch?: VlmRigCalibrationPatch | null;
}): TemplateRigProfile {
  const { template, doc } = input;
  const runtime = template.runtimeSets[0];
  const animNames = runtime?.animations.map((a) => a.name) ?? [];
  const requestedIdle = input.idleAnimation ?? template.custom?.rigProfile?.idleAnimation ?? template.custom?.idleAnimation;
  const idleAnimation = requestedIdle && animNames.includes(requestedIdle)
    ? requestedIdle
    : animNames.find((n) => n === 'idle')
      ?? animNames.find((n) => /idle/iu.test(n))
      ?? animNames.find((n) => /daiji|待机|stand|zhanli|站立|wait/iu.test(n))
      ?? animNames[0]
      ?? '';
  const idleReferenceTime = input.idleReferenceTime
    ?? template.custom?.rigProfile?.idleReferenceTime
    ?? template.custom?.idleReferenceTime
    ?? selectOptimalIdleReferenceTime(doc, idleAnimation);

  const world = idleAnimation
    ? evaluateAnimationPose(doc, idleAnimation, idleReferenceTime, { loop: false }).bones
    : evaluateSetupWorldTransforms(doc);

  const liveIndex = buildLiveAttachmentIndex(doc, idleAnimation, idleReferenceTime);
  const dominantMeshBoneByRegion = buildDominantMeshBoneMap(doc, liveIndex);

  // Evaluate world bounds of every referenced attachment at `idleReferenceTime` (preferring each part's primary live/idle slot).
  const partBoundsByRegion = new Map<string, AttachmentWorldBounds>();
  for (const part of runtime?.parts ?? []) {
    const primaryUse = liveIndex.primaryUseOf(part.regionName);
    if (!primaryUse) continue;
    const skin = doc.skins[primaryUse.skinIndex];
    const group = skin?.slots.find((g) => g.slot === primaryUse.slotIndex);
    const entry = group?.entries.find((e) => {
      const k = e.key ? doc.strings[e.key - 1] : '';
      return k === primaryUse.attachmentKey && attachmentPath(doc, e.key, e.attachment) === part.regionName;
    });
    if (!entry) continue;
    const att = entry.attachment;
    if (att.type !== 'region' && att.type !== 'mesh') continue;
    const bounds = computeAttachmentWorldBounds(doc, primaryUse.slotIndex, att, world);
    if (bounds) partBoundsByRegion.set(part.regionName, bounds);
  }
  const defaultSkin = doc.skins[0];
  if (defaultSkin) {
    for (const group of defaultSkin.slots) {
      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh') continue;
        const rName = attachmentPath(doc, entry.key, att);
        if (!rName || partBoundsByRegion.has(rName)) continue;
        const bounds = computeAttachmentWorldBounds(doc, group.slot, att, world);
        if (bounds) partBoundsByRegion.set(rName, bounds);
      }
    }
  }

  const { coreBones, archetype: topoArchetype, riderRoots } = inferCoreBonesAndArchetype(
    template,
    doc,
    world,
    partBoundsByRegion,
    liveIndex,
    dominantMeshBoneByRegion,
  );
  const archetype = input.vlmPatch?.archetype ?? topoArchetype;

  // Compute character vertical & horizontal coordinate frame strictly from ACTIVE IDLE non-weapon/non-FX/non-mount parts first.
  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  const accumulateFrameBounds = (requireIdleActive: boolean) => {
    for (const part of runtime?.parts ?? []) {
      if (isLikelyWeaponOrFxPart(part, doc) || isPureFxBlendPart(part)) continue;
      const pUse = liveIndex.primaryUseOf(part.regionName);
      if (requireIdleActive && !pUse?.inIdle) continue;
      const rawBone = pUse?.boneIndex ?? (doc.slots[part.attachmentUses[0]?.slotIndex ?? -1]?.bone ?? 0);
      const effBone = dominantMeshBoneByRegion.get(part.regionName) ?? rawBone;
      if (archetype !== 'quadruped_creature' && isBoneInMountSubtree(doc, effBone, coreBones.mountRoot, riderRoots)) continue;
      const b = partBoundsByRegion.get(part.regionName);
      if (!b) continue;
      minY = Math.min(minY, b.minY);
      maxY = Math.max(maxY, b.maxY);
      minX = Math.min(minX, b.minX);
      maxX = Math.max(maxX, b.maxX);
    }
  };
  accumulateFrameBounds(true);
  if (!Number.isFinite(minY)) accumulateFrameBounds(false);
  if (!Number.isFinite(minY)) {
    for (const b of partBoundsByRegion.values()) {
      minY = Math.min(minY, b.minY);
      maxY = Math.max(maxY, b.maxY);
      minX = Math.min(minX, b.minX);
      maxX = Math.max(maxX, b.maxX);
    }
  }
  if (!Number.isFinite(minY)) {
    minY = 0;
    maxY = 200;
    minX = -100;
    maxX = 100;
  }
  const spanY = Math.max(20, maxY - minY);
  const spanX = Math.max(20, maxX - minX);
  const centerX = (minX + maxX) / 2;
  const normY = (wy: number) => 1 - (wy - minY) / spanY;
  const normX = (wx: number) => (wx - centerX) / spanX;

  // Detect shared packed atlas rectangles (Alias parts like `主角召唤（白色）` `b_jiao_01`/`b_jiao_02`).
  const aliasMasterByRect = new Map<string, string>();
  for (const part of runtime?.parts ?? []) {
    const r = part.region;
    const key = `${r.pageName}:${r.x},${r.y},${r.packedWidth},${r.packedHeight}`;
    if (!aliasMasterByRect.has(key)) aliasMasterByRect.set(key, part.regionName);
  }

  const canonicalTemplateKey = template.custom
    ? `${template.custom.code ?? ''}${template.custom.name ?? ''}`.trim() || template.templateKey
    : template.templateId;
  const partRoles: Record<string, TemplatePartRoleEntry> = {};
  for (const part of runtime?.parts ?? []) {
    const classified = classifySinglePart(
      canonicalTemplateKey,
      part,
      doc,
      world,
      coreBones,
      archetype,
      partBoundsByRegion.get(part.regionName),
      normY,
      normX,
      spanX,
      spanY,
      aliasMasterByRect,
      liveIndex,
      dominantMeshBoneByRegion,
      riderRoots,
    );
    // Reconcile built-in shipped templates with curated `TEMPLATE_LABEL_OVERRIDES` when no VLM override was passed.
    const vlmRole = input.vlmPatch?.partRoles?.[part.regionName];
    if (!template.custom && !vlmRole && !classified.isUnused && !classified.multiplyShadow) {
      const ovLabel = templateLabelOverrideOf(canonicalTemplateKey, part.regionName);
      if (ovLabel) {
        const cleanOv = sanitizeSlotLabel(ovLabel);
        if (cleanOv) {
          classified.label = cleanOv;
          const ovLeft = /^L\s+/u.test(cleanOv) || (!/^R\s+/u.test(cleanOv) && normX(partBoundsByRegion.get(part.regionName)?.cx ?? centerX) <= 0);
          if (/\b(?:ORNAMENT|EARRING)\b/u.test(cleanOv)) {
            classified.kind = 'ornament'; classified.anatomyRole = 'ornament'; classified.isCoreAnatomy = false;
          } else if (/\bRIBBON\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = 'ribbon'; classified.isCoreAnatomy = false;
          } else if (/\bCAPE\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = 'cape'; classified.isCoreAnatomy = false;
          } else if (/\b(?:FRONT HEM|HIP GUARD|SKIRT)\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = 'skirt'; classified.isCoreAnatomy = false;
          } else if (/\bBACK HAIR\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = 'back_hair'; classified.isCoreAnatomy = false;
          } else if (/\b(?:HAIR|HELMET)\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = 'front_hair'; classified.isCoreAnatomy = false;
          } else if (/\b(?:SHLDR|SHOULDER)\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = 'shoulder_armor'; classified.isCoreAnatomy = false;
          } else if (/\bSLEEVE\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = ovLeft ? 'l_sleeve' : 'r_sleeve';
          } else if (/\bBRACER\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = 'bracer'; classified.isCoreAnatomy = false;
          } else if (/\b(?:HAND|FINGERS|FACE)\b/u.test(cleanOv)) {
            classified.kind = 'limb';
            classified.anatomyRole = /\bFACE\b/u.test(cleanOv) ? 'face_swap' : (ovLeft ? 'l_hand' : 'r_hand');
            classified.isCoreAnatomy = true;
          } else if (/\bFOOT\b/u.test(cleanOv)) {
            classified.kind = 'limb'; classified.anatomyRole = ovLeft ? 'l_foot' : 'r_foot'; classified.isCoreAnatomy = true;
          } else if (/\bUP-ARM\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = ovLeft ? 'l_upper_arm' : 'r_upper_arm'; classified.isCoreAnatomy = true;
          } else if (/\bFOREARM\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = ovLeft ? 'l_forearm' : 'r_forearm'; classified.isCoreAnatomy = true;
          } else if (/\bSHIN\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = ovLeft ? 'l_shin' : 'r_shin'; classified.isCoreAnatomy = true;
          } else if (/\bTHIGH\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = ovLeft ? 'l_thigh' : 'r_thigh'; classified.isCoreAnatomy = true;
          } else if (/\bTORSO\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = 'torso'; classified.isCoreAnatomy = true;
          } else if (/\bBELT\b/u.test(cleanOv)) {
            classified.kind = 'body'; classified.anatomyRole = 'torso'; classified.isCoreAnatomy = false;
          } else if (/\bWEAPON\b/u.test(cleanOv)) {
            classified.kind = 'weapon'; classified.anatomyRole = 'weapon'; classified.isCoreAnatomy = false;
          }
        }
      }
    }
    // Apply VLM patch if provided (never overriding dead `isUnused` or `multiplyShadow` facts!).
    if (vlmRole && !classified.isUnused && !classified.multiplyShadow) {
      if (vlmRole.kind) classified.kind = vlmRole.kind;
      if (vlmRole.anatomyRole) classified.anatomyRole = vlmRole.anatomyRole;
      if (vlmRole.label) classified.label = sanitizeSlotLabel(vlmRole.label) || classified.label;
    }
    partRoles[part.regionName] = classified;
  }

  // Same-slot HEAD propagation: when an inactive alternate attachment on a slot is `head` (e.g. `6018董卓` `c_toutou` on slot `dz_huzi2`),
  // ensure the active primary attachment sharing that exact head slot (`dz_huzi`) is also promoted to `head` so `activeHeads > 0`.
  if (defaultSkin && archetype !== 'quadruped_creature') {
    const headSlots = new Set<number>();
    for (const group of defaultSkin.slots) {
      const hasHeadInSlot = group.entries.some((e) => {
        if (e.attachment.type !== 'region' && e.attachment.type !== 'mesh' && e.attachment.type !== 'linkedmesh') return false;
        const rName = attachmentPath(doc, e.key, e.attachment);
        return Boolean(rName && partRoles[rName]?.kind === 'head' && !partRoles[rName]?.isUnused);
      });
      if (hasHeadInSlot) headSlots.add(group.slot);
    }
    for (const slotIdx of headSlots) {
      const group = defaultSkin.slots.find((g) => g.slot === slotIdx);
      if (!group) continue;
      for (const e of group.entries) {
        if (e.attachment.type !== 'region' && e.attachment.type !== 'mesh' && e.attachment.type !== 'linkedmesh') continue;
        const rName = attachmentPath(doc, e.key, e.attachment);
        if (!rName) continue;
        const role = partRoles[rName];
        if (!role || role.isUnused || role.multiplyShadow || role.kind === 'head' || role.anatomyRole === 'face_swap') continue;
        if (input.vlmPatch?.partRoles?.[rName]?.kind) continue;
        const pUse = liveIndex.primaryUseOf(rName);
        if (pUse?.slotIndex === slotIdx && pUse.inIdle) {
          partRoles[rName] = {
            ...role,
            kind: 'head',
            anatomyRole: 'head',
            label: 'HEAD',
            isCoreAnatomy: true,
          };
        }
      }
    }
  }

  // Cluster multi-attachment switch groups & compute `activeIdleRegions` BEFORE head/torso rescue passes!
  const activeIdleRegions = new Set<string>();
  if (defaultSkin) {
    const idleSnap = idleAnimation
      ? evaluateAnimationPose(doc, idleAnimation, idleReferenceTime, { loop: false })
      : null;
    const activeBySlot = new Map<number, string>();
    if (idleSnap) {
      for (const s of idleSnap.activeSlots) activeBySlot.set(s.slot, s.attachment);
    } else {
      doc.slots.forEach((s, idx) => {
        const attName = s.attachment ? doc.strings[s.attachment - 1] : undefined;
        if (attName) activeBySlot.set(idx, attName);
      });
    }
    for (const group of defaultSkin.slots) {
      const wanted = activeBySlot.get(group.slot);
      const activeRegions = group.entries
        .map((e) => {
          const att = e.attachment;
          if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') return null;
          const rName = attachmentPath(doc, e.key, att);
          const keyStr = att.name ? doc.strings[att.name - 1] : doc.strings[e.key - 1];
          if (wanted && rName && (keyStr === wanted || rName === wanted)) {
            activeIdleRegions.add(rName);
          }
          return rName;
        })
        .filter((r): r is string => Boolean(r && partRoles[r] && !partRoles[r].isUnused && partRoles[r].kind !== 'effect'));
      const unique = [...new Set(activeRegions)];
      if (unique.length >= 2) {
        const groupName = `slot_${group.slot}_${doc.slots[group.slot]?.name ?? 'swap'}`;
        for (const rName of unique) {
          partRoles[rName].switchGroup ??= groupName;
        }
      }
    }
  }

  // Zero-active-head rescue pass: when a rig uses opaque/abbreviated/compound head attachment names OR only has inactive alt heads,
  // promote the primary active idle head-slot attachment(s) on `coreBones.head` (or upper head zone) so `activeHeads >= 1`.
  const hasActiveIdleHead = Object.entries(partRoles).some(([rn, r]) => r.kind === 'head' && !r.isUnused && activeIdleRegions.has(rn));
  if (!hasActiveIdleHead && archetype !== 'quadruped_creature') {
    const effectiveBoneOfPart = (part: TemplateOriginalPart): number => {
      const pUse = liveIndex.primaryUseOf(part.regionName);
      const fallback = pUse?.boneIndex ?? (doc.slots[part.attachmentUses[0]?.slotIndex ?? -1]?.bone ?? 0);
      return dominantMeshBoneByRegion.get(part.regionName) ?? fallback;
    };
    const isHairOrHelmetPart = (part: TemplateOriginalPart, role: TemplatePartRoleEntry): boolean => {
      if (['HELMET', 'COLLAR', 'CAPE', 'SHLDR', 'L SHLDR', 'R SHLDR', 'BELT'].includes(role.label)) return true;
      const base = part.regionName.split('/').at(-1) ?? part.regionName;
      return /^(?:toufa|tuofa|binfa|qianfa|liuhai|fahou|houfa|mawei|bianzi|changfa|tf\d+|fa\d+|hair|touguan|touding|toukui|toushi)$/iu.test(base)
        || /toufa|houfa|liuhai|touguan|toukui|touding/iu.test(base);
    };
    const pickBestSlotRegions = (
      candidates: Array<{ part: TemplateOriginalPart; slotIndex: number; score: number }>,
    ): { slotIndex: number; regions: string[]; bone: number } | null => {
      const bySlot = new Map<number, { bestScore: number; regions: string[]; bone: number }>();
      for (const c of candidates) {
        const prev = bySlot.get(c.slotIndex);
        if (prev) {
          prev.bestScore = Math.max(prev.bestScore, c.score);
          prev.regions.push(c.part.regionName);
        } else {
          bySlot.set(c.slotIndex, { bestScore: c.score, regions: [c.part.regionName], bone: effectiveBoneOfPart(c.part) });
        }
      }
      let best: { slotIndex: number; regions: string[]; bone: number; score: number } | null = null;
      for (const [slotIndex, bucket] of bySlot) {
        if (!best || bucket.bestScore > best.score) best = { slotIndex, regions: bucket.regions, bone: bucket.bone, score: bucket.bestScore };
      }
      return best;
    };

    const collectCandidates = (mode: 'onHeadBody' | 'onHeadFace' | 'upperZoneAny') => {
      const out: Array<{ part: TemplateOriginalPart; slotIndex: number; score: number }> = [];
      for (const part of runtime?.parts ?? []) {
        const role = partRoles[part.regionName];
        if (!role || role.isUnused || role.multiplyShadow) continue;
        if (role.kind === 'effect' || role.kind === 'mount' || role.kind === 'weapon') continue;
        if (!activeIdleRegions.has(part.regionName)) continue;
        if (input.vlmPatch?.partRoles?.[part.regionName]?.kind) continue;
        const pUse = liveIndex.primaryUseOf(part.regionName);
        const sIdx = pUse?.slotIndex ?? part.attachmentUses[0]?.slotIndex ?? -1;
        if (sIdx < 0) continue;
        const effBone = effectiveBoneOfPart(part);
        const pb = partBoundsByRegion.get(part.regionName);
        const ny = pb ? normY(pb.cy) : normY(world[effBone]?.worldY ?? 0);
        const absNx = Math.abs(pb ? normX(pb.cx) : normX(world[effBone]?.worldX ?? 0));
        const area = Math.max(1, part.region.width * part.region.height);
        const onHead = coreBones.head !== undefined && (effBone === coreBones.head || isDescendantOf(doc, effBone, coreBones.head));
        if (mode === 'onHeadBody') {
          if (!onHead || role.kind !== 'body' || isHairOrHelmetPart(part, role)) continue;
          const directBonus = effBone === coreBones.head ? 3 : 1;
          out.push({ part, slotIndex: sIdx, score: area * directBonus * (1 - Math.min(0.6, absNx)) });
        } else if (mode === 'onHeadFace') {
          if (!onHead || (role.anatomyRole !== 'face_swap' && role.kind !== 'body')) continue;
          const directBonus = effBone === coreBones.head ? 3 : 1;
          const faceBonus = role.anatomyRole === 'face_swap' ? 2 : 0.6;
          out.push({ part, slotIndex: sIdx, score: area * directBonus * faceBonus });
        } else {
          if (ny > 0.56) continue;
          if (role.kind === 'limb' && role.anatomyRole !== 'face_swap') continue;
          const notHairMult = isHairOrHelmetPart(part, role) ? 0.25 : 1.0;
          const faceBonus = role.anatomyRole === 'face_swap' ? 2.5 : 1.0;
          const topBonus = Math.max(0.2, 1.2 - ny * 1.5);
          out.push({ part, slotIndex: sIdx, score: area * notHairMult * faceBonus * topBonus * (1 - Math.min(0.6, absNx)) });
        }
      }
      return out;
    };

    const chosen = pickBestSlotRegions(collectCandidates('onHeadBody'))
      ?? pickBestSlotRegions(collectCandidates('onHeadFace'))
      ?? pickBestSlotRegions(collectCandidates('upperZoneAny'));
    if (chosen) {
      // Also include sibling regions in the same slot if active, or promote the chosen active region(s).
      for (const rName of chosen.regions) {
        partRoles[rName] = {
          ...partRoles[rName],
          kind: 'head',
          anatomyRole: 'head',
          label: 'HEAD',
          isCoreAnatomy: true,
        };
      }
      if (coreBones.head === undefined && chosen.bone > 0) {
        coreBones.head = chosen.bone;
      }
    }
  }

  // Ensure `coreBones.head` never collides with any limb joint bone (`590黄泉·伊邪那美` `6:z_11`).
  if (coreBones.head !== undefined) {
    for (const limbKey of [
      'lUpperArm', 'lForearm', 'lHand',
      'rUpperArm', 'rForearm', 'rHand',
      'lThigh', 'lShin', 'lFoot',
      'rThigh', 'rShin', 'rFoot',
    ] as const) {
      if (coreBones[limbKey] === coreBones.head) coreBones[limbKey] = undefined;
    }
  }

  // Reconcile active idle HEAD parts vs `coreBones.head`:
  // Ensure `coreBones.head` owns all active idle protagonist head parts (never leaving a stale/detached `coreBones.head`!).
  if (archetype !== 'quadruped_creature') {
    const activeHeadParts = Object.entries(partRoles)
      .filter(([rn, r]) => r.kind === 'head' && !r.isUnused && activeIdleRegions.has(rn));
    if (activeHeadParts.length > 0) {
      const limbAnchors = [
        coreBones.lUpperArm, coreBones.lForearm, coreBones.lHand,
        coreBones.rUpperArm, coreBones.rForearm, coreBones.rHand,
        coreBones.lThigh, coreBones.lShin, coreBones.lFoot,
        coreBones.rThigh, coreBones.rShin, coreBones.rFoot,
      ].filter((b): b is number => b !== undefined && b > 0);
      const isSafeHeadBone = (b: number): boolean => (
        b > 0
        && !isBoneInMountSubtree(doc, b, coreBones.mountRoot, riderRoots)
        && !limbAnchors.some((lb) => isDescendantOf(doc, lb, b))
      );
      const boneOfHeadPart = (rn: string): number => {
        const pUse = liveIndex.primaryUseOf(rn);
        return dominantMeshBoneByRegion.get(rn) ?? (pUse?.boneIndex ?? -1);
      };
      const headBones = [...new Set(activeHeadParts.map(([rn]) => boneOfHeadPart(rn)).filter((b) => b > 0))];
      const allUnderCurrent = coreBones.head !== undefined && headBones.every((b) => b === coreBones.head || isDescendantOf(doc, b, coreBones.head));
      if (!allUnderCurrent && headBones.length > 0) {
        // Compute lowest common ancestor of `headBones`; adopt it if safe (doesn't capture any limbs).
        const ancLists = headBones.map((b) => boneAncestors(doc, b));
        const common = ancLists[0].find((anc) => ancLists.every((list) => list.includes(anc)));
        if (common !== undefined && isSafeHeadBone(common)) {
          coreBones.head = common;
        } else {
          // Separate detached branches (e.g. protagonist head + companion/alt head): pick the primary protagonist head bone
          // (preferring the one already owning `coreBones.head`, or highest/largest active head part) and demote off-subtree secondary heads!
          let primaryHeadBone = coreBones.head !== undefined && headBones.some((b) => b === coreBones.head || isDescendantOf(doc, b, coreBones.head))
            ? coreBones.head
            : undefined;
          if (primaryHeadBone === undefined) {
            const safeCands = headBones.filter(isSafeHeadBone);
            if (safeCands.length > 0) {
              safeCands.sort((a, b) => (normY(world[a]?.worldY ?? 0) - normY(world[b]?.worldY ?? 0)) || (a - b));
              primaryHeadBone = safeCands[0];
              coreBones.head = primaryHeadBone;
            }
          }
          if (primaryHeadBone !== undefined) {
            for (const [rn, r] of activeHeadParts) {
              const b = boneOfHeadPart(rn);
              if (b > 0 && b !== primaryHeadBone && !isDescendantOf(doc, b, primaryHeadBone)) {
                if (!input.vlmPatch?.partRoles?.[rn]?.kind) {
                  r.kind = 'body';
                  r.anatomyRole = 'front_hair';
                  r.label = 'HAIR';
                  r.isCoreAnatomy = false;
                }
              }
            }
          }
        }
      }
    }
  }

  // Enforce `templateLibraryHost` invariant: two regions sharing the exact same packed atlas rectangle MUST share the same lane (`kind` compatible)!
  for (const part of runtime?.parts ?? []) {
    const entry = partRoles[part.regionName];
    if (entry?.sharedAtlasAliasOf && partRoles[entry.sharedAtlasAliasOf]) {
      const master = partRoles[entry.sharedAtlasAliasOf];
      // If master was unused but alias is used, promote master to alias's kind so atlas-rect lane invariant holds!
      if (master.isUnused && !entry.isUnused) {
        master.kind = entry.kind;
      } else if (!master.isUnused && entry.isUnused) {
        entry.kind = master.kind;
      } else if (master.kind !== entry.kind) {
        entry.kind = master.kind;
      }
    }
  }

  // Attach `idleHint` (`nx`, `ny`, `active`) and mark non-idle switch-group alternates (`ALT <label>`)
  // while keeping active canonical role labels clean (`WAIST`, `HEAD`, `TORSO`) so `buildSlotLabels`
  // can perform deterministic spatial disambiguation both in pre-generation previews and during sheet layout!
  markSwitchAlternatesAndIdleHints(
    partRoles,
    partBoundsByRegion,
    activeIdleRegions,
    normX,
    normY,
    input.vlmPatch?.partRoles,
  );

  // Canonical Primary-HEAD Post-Pass: when a multi-layer rig (`25003 水镜管家`, `571 玉藻前灵眠`, `511 何进`, `209 祝融`, `415 贾诩`, `540 文鸯`)
  // exposes >= 2 active idle `head` slots (numbered `z_tou_0..18` hair/accessory layers, hairpins on `tou2`/`tou3`, or a separate active `lian`/`bq_daiji` face overlay),
  // elect ONE canonical active protagonist `HEAD` slot and cleanly demote secondary active slots (plus tiny numbered `*_tou_\d+` sub-slices) to `face_swap` / `front_hair` / `back_hair`.
  if (archetype !== 'quadruped_creature') {
    const activeHeadEntries = Object.entries(partRoles).filter(([rn, r]) => (
      !r.isUnused
      && !r.multiplyShadow
      && !r.sharedAtlasAliasOf
      && !input.vlmPatch?.partRoles?.[rn]?.kind
      && r.kind === 'head'
      && r.idleHint?.active
    ));
    const slotOfRegion = (rn: string): number => liveIndex.primaryUseOf(rn)?.slotIndex ?? -1;
    const distinctActiveHeadSlots = new Set(activeHeadEntries.map(([rn]) => slotOfRegion(rn)).filter((s) => s >= 0));
    if (distinctActiveHeadSlots.size >= 2) {
      const hasExplicitTouActive = activeHeadEntries.some(([rn]) => {
        const b = stripRigPrefix((rn.split('/').at(-1) ?? rn).toLowerCase());
        return /^(?:tou|head|toutou|fatou|00bu_0|bu_0|daiji)$/iu.test(b);
      });
      const scoreActiveHead = (rn: string): number => {
        const p = runtime?.parts.find((x) => x.regionName === rn);
        const pb = partBoundsByRegion.get(rn);
        const w = pb?.width ?? p?.region.originalWidth ?? 40;
        const h = pb?.height ?? p?.region.originalHeight ?? 40;
        const area = Math.max(1, w * h);
        const aspect = Math.min(w, h) / Math.max(1, Math.max(w, h));
        const raw = (rn.split('/').at(-1) ?? rn).toLowerCase();
        const stripped = stripRigPrefix(raw);
        const absNx = Math.abs(partRoles[rn]?.idleHint?.nx ?? 0);
        const effBone = dominantMeshBoneByRegion.get(rn) ?? liveIndex.primaryUseOf(rn)?.boneIndex ?? -1;
        let sc = area * (1 - Math.min(0.6, absNx));
        if (aspect >= 0.65) sc *= 1.45;
        else if (aspect < 0.52) sc *= 0.30;
        if (effBone === coreBones.head) sc *= 1.5;
        if (/^(?:tou|head|toutou|fatou|00bu_0|bu_0|daiji|cemian)$/iu.test(stripped)) sc *= 3.5;
        else if (/^(?:lian|z_lian)$/iu.test(stripped)) sc *= hasExplicitTouActive ? 0.25 : 2.8;
        if (/(?:toushi|fagu|zanzi|fazan|maoshi|mawei|toufa|liuhai|erduo)/iu.test(raw)) sc *= 0.12;
        if (/^(?:bq|xbq)_|wuguan|biaoqing/iu.test(raw)) sc *= 0.10;
        if (/^(?:00z|nn_z|z)_\d+$/iu.test(raw)) sc *= 0.25;
        return sc;
      };
      let primaryHeadRn = activeHeadEntries[0][0];
      let bestHeadScore = -1;
      for (const [rn] of activeHeadEntries) {
        const sc = scoreActiveHead(rn);
        if (sc > bestHeadScore) {
          bestHeadScore = sc;
          primaryHeadRn = rn;
        }
      }
      const primaryHeadSlot = slotOfRegion(primaryHeadRn);
      const primaryHeadPart = runtime?.parts.find((x) => x.regionName === primaryHeadRn);
      const primaryHeadBounds = partBoundsByRegion.get(primaryHeadRn);
      const primaryHeadArea = Math.max(
        1,
        (primaryHeadBounds?.width ?? primaryHeadPart?.region.originalWidth ?? 60)
        * (primaryHeadBounds?.height ?? primaryHeadPart?.region.originalHeight ?? 60),
      );
      const demotedSlots = new Map<number, { kind: TemplatePartKind; anatomyRole: TemplateAnatomyRole; baseLabel: string; isCore: boolean }>();
      for (const [rn] of activeHeadEntries) {
        const sIdx = slotOfRegion(rn);
        if (sIdx === primaryHeadSlot) continue;
        const p = runtime?.parts.find((x) => x.regionName === rn);
        const pb = partBoundsByRegion.get(rn);
        const w = pb?.width ?? p?.region.originalWidth ?? 40;
        const h = pb?.height ?? p?.region.originalHeight ?? 40;
        const raw = (rn.split('/').at(-1) ?? rn).toLowerCase();
        const stripped = stripRigPrefix(raw);
        const isFaceOverlay = (
          EXPLICIT_FACE_FEATURE_RE.test(raw)
          || EXPRESSION_SWAP_RE.test(raw)
          || /^(?:bq|xbq)_/iu.test(raw)
          || (hasExplicitTouActive && /^lian(?:$|_)/iu.test(stripped))
          || (sIdx > primaryHeadSlot && w > h * 1.45 && w * h < primaryHeadArea * 0.72 && !/fagu|zanzi|toushi|mao|kui/iu.test(raw))
        );
        if (isFaceOverlay) {
          demotedSlots.set(sIdx, { kind: 'limb', anatomyRole: 'face_swap', baseLabel: 'FACE', isCore: true });
        } else {
          const isRear = sIdx >= 0 && primaryHeadSlot >= 0 && sIdx < primaryHeadSlot;
          const isHelmet = /toushi|mao|kui|guan/iu.test(raw);
          demotedSlots.set(sIdx, {
            kind: 'body',
            anatomyRole: isRear ? 'back_hair' : 'front_hair',
            baseLabel: isHelmet ? 'HELMET' : (isRear ? 'BACK HAIR' : 'HAIR'),
            isCore: false,
          });
        }
      }
      // Demote every part in demoted active slots (including inactive same-slot switch-group siblings!).
      for (const [rn, r] of Object.entries(partRoles)) {
        if (r.isUnused || r.multiplyShadow || input.vlmPatch?.partRoles?.[rn]?.kind) continue;
        const sIdx = slotOfRegion(rn);
        const demotion = demotedSlots.get(sIdx);
        if (demotion) {
          const prefix = r.label.startsWith('BK ') ? 'BK' : r.label.startsWith('ALT ') ? 'ALT' : (!r.idleHint?.active ? 'ALT' : '');
          r.kind = demotion.kind;
          r.anatomyRole = demotion.anatomyRole;
          r.isCoreAnatomy = demotion.isCore;
          r.label = sanitizeSlotLabel(prefix ? labelWithPrefix(demotion.baseLabel, prefix) : demotion.baseLabel) || demotion.baseLabel;
          continue;
        }
        // Also demote tiny/elongated numbered `*_tou_\d+` sub-slices on non-primary inactive slots (`25003`/`571` `b_tou_4..12`, `c_tou_2..9`).
        if (r.kind === 'head' && !r.idleHint?.active && sIdx !== primaryHeadSlot && /_tou_\d+$/iu.test(rn)) {
          const p = runtime?.parts.find((x) => x.regionName === rn);
          const pb = partBoundsByRegion.get(rn);
          const w = pb?.width ?? p?.region.originalWidth ?? 40;
          const h = pb?.height ?? p?.region.originalHeight ?? 40;
          const area = w * h;
          const aspect = Math.min(w, h) / Math.max(1, Math.max(w, h));
          if (area < primaryHeadArea * 0.55 || aspect < 0.55) {
            const prefix = /^(?:b|bk|back|bei)_/iu.test(rn) ? 'BK' : 'ALT';
            r.kind = 'body';
            r.anatomyRole = 'front_hair';
            r.isCoreAnatomy = false;
            r.label = sanitizeSlotLabel(labelWithPrefix('HAIR', prefix)) || 'ALT HAIR';
          }
        }
      }
    }
  }

  // Structural post-passes (after idleHint & activeIdleRegions are known, unless VLM explicitly overrode):
  // A) Integral wide sleeves (`l_sleeve`/`r_sleeve` with no separate forearm on that side) promote ONLY the single
  //    largest primary outer sleeve (never dark inner linings `*anbu`/`*neichen` or duplicate overlapping sleeve layers!)
  //    to `isCoreAnatomy: true` so redundant sleeve linings stay omittable on complex 80+ part rigs like `570 玉藻前天狩`.
  const SLEEVE_INNER_LINING_RE = /(?:anbu|neichen|lining|shadow|dark)/iu;
  for (const sideKey of ['l', 'r'] as const) {
    const forearmRole = sideKey === 'l' ? 'l_forearm' : 'r_forearm';
    const sleeveRole = sideKey === 'l' ? 'l_sleeve' : 'r_sleeve';
    const hasForearm = Object.values(partRoles).some((r) => !r.isUnused && r.anatomyRole === forearmRole);
    const sleeves = Object.entries(partRoles).filter(([, r]) => !r.isUnused && r.anatomyRole === sleeveRole);
    if (!sleeves.length) continue;
    let primarySleeveRn: string | null = null;
    if (!hasForearm) {
      const candidates = sleeves.filter(([rn]) => !SLEEVE_INNER_LINING_RE.test(rn));
      const pool = candidates.length > 0 ? candidates : sleeves;
      const activePool = pool.filter(([, r]) => r.idleHint?.active);
      const pickPool = activePool.length > 0 ? activePool : pool;
      let bestArea = -1;
      for (const [rn] of pickPool) {
        const b = partBoundsByRegion.get(rn);
        const p = runtime?.parts.find((x) => x.regionName === rn);
        const area = (b?.width ?? p?.region.originalWidth ?? 1) * (b?.height ?? p?.region.originalHeight ?? 1);
        if (area > bestArea) {
          bestArea = area;
          primarySleeveRn = rn;
        }
      }
    }
    for (const [rn, r] of sleeves) {
      if (input.vlmPatch?.partRoles?.[rn]?.anatomyRole) continue;
      if (!hasForearm) {
        r.isCoreAnatomy = rn === primarySleeveRn;
      } else {
        r.isCoreAnatomy = false;
      }
    }
  }

  // B) Canonical Primary-TORSO Post-Pass: scope to protagonist spine/pelvis subtree, prioritize true torso/chest bones
  //    over pelvis belts and flowing multi-bone rear cloth chains, and demote lower-body parts to `SKIRT`/`BELT` (not `LAPEL`).
  if (archetype !== 'quadruped_creature') {
    const allActiveTorsos = Object.entries(partRoles).filter(([rn, r]) => (
      !r.isUnused
      && !r.multiplyShadow
      && !r.sharedAtlasAliasOf
      && !input.vlmPatch?.partRoles?.[rn]?.label
      && r.anatomyRole === 'torso'
      && r.label === 'TORSO'
      && r.idleHint?.active
    ));
    const meshBoneStatsForTorso = (rn: string): { onProtagonist: boolean; weightedToTorsoOrChest: boolean; freeChainLen: number } => {
      const pUse = liveIndex.primaryUseOf(rn);
      const rawBone = pUse?.boneIndex ?? -1;
      const pBone = dominantMeshBoneByRegion.get(rn) ?? rawBone;
      const onPelvis = coreBones.pelvis === undefined || isDescendantOf(doc, pBone, coreBones.pelvis);
      let torsoOrChestW = 0;
      let totalW = 0;
      let freeChainLen = 0;
      if (defaultSkin && pUse) {
        const grp = defaultSkin.slots.find((g) => g.slot === pUse.slotIndex);
        const ent = grp?.entries.find((e) => attachmentPath(doc, e.key, e.attachment) === rn);
        const att = ent?.attachment;
        if (att && att.type === 'mesh' && att.vertices.weighted) {
          for (const pv of att.vertices.perVertex) {
            for (const [bIdx, , , w] of pv) {
              if (w <= 1e-4) continue;
              totalW += w;
              if (bIdx === coreBones.torso || bIdx === coreBones.chest || isDescendantOf(doc, bIdx, coreBones.torso) || isDescendantOf(doc, bIdx, coreBones.chest)) {
                torsoOrChestW += w;
              }
            }
          }
          const ex = extractMeshBoneChain(doc, att, world);
          if (ex) {
            freeChainLen = ex.bones.filter((b) => !isProtectedCoreLimbOrSpineSubtree(b, coreBones)).length;
          }
        }
      }
      const primaryOnTorsoChest = pBone === coreBones.torso || pBone === coreBones.chest;
      const weightedToTorsoOrChest = primaryOnTorsoChest || (totalW > 0 && torsoOrChestW / totalW >= 0.35);
      return {
        onProtagonist: onPelvis || weightedToTorsoOrChest,
        weightedToTorsoOrChest,
        freeChainLen,
      };
    };

    const protagonistTorsos = allActiveTorsos.filter(([rn]) => meshBoneStatsForTorso(rn).onProtagonist);
    if (protagonistTorsos.length >= 1) {
      const protagSet = new Set(protagonistTorsos.map(([rn]) => rn));
      for (const [rn, r] of allActiveTorsos) {
        if (!protagSet.has(rn)) {
          // Detached non-protagonist companion/spirit body (e.g. `6003吕玲绮` floating beast `shenti`) must not collide with protagonist `TORSO`.
          r.label = 'BODY';
          r.isCoreAnatomy = false;
        }
      }
    }
    const activeTorsos = protagonistTorsos.length >= 2 ? protagonistTorsos : (protagonistTorsos.length === 1 ? [] : allActiveTorsos);
    if (activeTorsos.length >= 2) {
      let primaryRn = activeTorsos[0][0];
      let bestScore = -1;
      let primaryNy = 0.5;
      let primaryArea = 0;
      let primarySlotIdx = 0;
      const statsMap = new Map(activeTorsos.map(([rn]) => [rn, meshBoneStatsForTorso(rn)]));
      const hasExplicitTorsoName = activeTorsos.some(([rn]) => {
        const base = stripRigPrefix((rn.split('/').at(-1) ?? rn).toLowerCase());
        return /^(?:shenti|shengti|shangyi|xiashen|shen|qugan)$/iu.test(base);
      });
      for (const [rn, r] of activeTorsos) {
        const b = partBoundsByRegion.get(rn);
        const area = b ? b.width * b.height : 100;
        const absNx = Math.abs(r.idleHint?.nx ?? 0);
        const ny = r.idleHint?.ny ?? 0.5;
        const st = statsMap.get(rn)!;
        const base = stripRigPrefix((rn.split('/').at(-1) ?? rn).toLowerCase());
        let sc = area * (1 - Math.min(0.6, absNx));
        if (st.weightedToTorsoOrChest) sc *= 2.5;
        else if (ny >= 0.56) sc *= 0.35;
        if (st.freeChainLen >= 3) sc *= 0.15;
        if (ny >= 0.60) sc *= 0.25;
        if (hasExplicitTorsoName && /^(?:yi\d*|ling|gaiyi|houyifu)$/iu.test(base)) sc *= 0.55;
        if (sc > bestScore) {
          bestScore = sc;
          primaryRn = rn;
          primaryNy = ny;
          primaryArea = area;
          primarySlotIdx = liveIndex.primaryUseOf(rn)?.slotIndex ?? 0;
        }
      }
      for (const [rn, r] of activeTorsos) {
        if (rn === primaryRn) {
          r.isCoreAnatomy = true;
          continue;
        }
        const b = partBoundsByRegion.get(rn);
        const area = b ? b.width * b.height : 0;
        const base = (rn.split('/').at(-1) ?? rn).toLowerCase();
        const ny = r.idleHint?.ny ?? 0.5;
        const st = statsMap.get(rn)!;
        const slotIdx = liveIndex.primaryUseOf(rn)?.slotIndex ?? 0;
        const isWideWaistBand = b !== undefined && b.width > b.height * 1.5 && ny >= 0.53 && ny < 0.63;
        if (st.freeChainLen >= 3 && !isWideWaistBand) {
          if (ny < 0.54) {
            r.anatomyRole = 'cape';
            r.isCoreAnatomy = false;
            r.label = 'CAPE';
          } else {
            r.anatomyRole = 'skirt';
            r.isCoreAnatomy = false;
            r.label = slotIdx < primarySlotIdx ? 'BK SKIRT' : 'SKIRT';
          }
        } else if (ny >= 0.60) {
          r.anatomyRole = 'skirt';
          r.isCoreAnatomy = false;
          r.label = slotIdx < primarySlotIdx ? 'BK SKIRT' : 'SKIRT';
        } else if (isWideWaistBand && !st.weightedToTorsoOrChest) {
          r.anatomyRole = 'torso';
          r.isCoreAnatomy = false;
          r.label = 'BELT';
        } else if (ny >= primaryNy + 0.10 && !st.weightedToTorsoOrChest) {
          r.anatomyRole = 'skirt';
          r.isCoreAnatomy = false;
          r.label = slotIdx < primarySlotIdx ? 'BK SKIRT' : 'SKIRT';
        } else if (area < primaryArea * 0.72 || ny < primaryNy - 0.05 || /^(?:yi\d*|ling|shangyi|gaiyi|houyifu)$/iu.test(stripRigPrefix(base))) {
          r.anatomyRole = 'collar';
          r.isCoreAnatomy = false;
          r.label = ny < primaryNy - 0.04 ? 'COLLAR' : 'LAPEL';
        } else {
          r.anatomyRole = 'collar';
          r.isCoreAnatomy = false;
          r.label = slotIdx < primarySlotIdx ? 'CAPE' : 'LAPEL';
          if (r.label === 'CAPE') r.anatomyRole = 'cape';
        }
      }
    }

    // Zero-active-torso rescue pass: if NO active protagonist `TORSO` exists (e.g. chest named `xiongjia` on `514刘琮`,
    // or all torso-bone parts fell into `chest_armor`/`skirt`/`BELT`), promote the best central active protagonist body part
    // on `torso`/`chest`/`pelvis` so every humanoid rig has >= 1 active protagonist `TORSO`.
    const hasActiveProtagTorsoNow = Object.entries(partRoles).some(([rn, r]) => (
      !r.isUnused
      && !r.multiplyShadow
      && r.anatomyRole === 'torso'
      && r.label === 'TORSO'
      && r.idleHint?.active
      && meshBoneStatsForTorso(rn).onProtagonist
    ));
    if (!hasActiveProtagTorsoNow) {
      let bestRn: string | null = null;
      let bestScore = -1;
      for (const [rn, r] of Object.entries(partRoles)) {
        if (r.isUnused || r.multiplyShadow || !r.idleHint?.active || r.kind !== 'body') continue;
        if (input.vlmPatch?.partRoles?.[rn]?.label) continue;
        if (['front_hair', 'back_hair', 'l_upper_arm', 'r_upper_arm', 'l_forearm', 'r_forearm', 'l_sleeve', 'r_sleeve', 'l_thigh', 'r_thigh', 'l_shin', 'r_shin', 'shoulder_armor', 'bracer'].includes(r.anatomyRole)) continue;
        const st = meshBoneStatsForTorso(rn);
        if (!st.onProtagonist) continue;
        const ny = r.idleHint.ny;
        const absNx = Math.abs(r.idleHint.nx);
        if (ny < 0.22 || ny > 0.78) continue;
        const b = partBoundsByRegion.get(rn);
        const area = b ? b.width * b.height : 100;
        let sc = area * (1 - Math.min(0.65, absNx));
        if (st.weightedToTorsoOrChest) sc *= 3.0;
        if (r.anatomyRole === 'chest_armor' || r.anatomyRole === 'torso') sc *= 2.5;
        if (r.label === 'BELT' || r.label === 'WAIST') sc *= 0.45;
        if (r.anatomyRole === 'cape' || r.anatomyRole === 'ribbon' || r.anatomyRole === 'wing') sc *= 0.25;
        if (ny >= 0.32 && ny <= 0.62) sc *= 1.5;
        if (sc > bestScore) {
          bestScore = sc;
          bestRn = rn;
        }
      }
      if (bestRn) {
        partRoles[bestRn] = {
          ...partRoles[bestRn],
          anatomyRole: 'torso',
          label: 'TORSO',
          isCoreAnatomy: true,
        };
      }
    }

    // C) Rear / Inner Skirt Layering Post-Pass: differentiate rear/inner skirt layers sitting strictly behind legs/torso in draw order.
    const activeGenericSkirts = Object.entries(partRoles).filter(([rn, r]) => (
      !r.isUnused
      && !r.sharedAtlasAliasOf
      && !input.vlmPatch?.partRoles?.[rn]?.label
      && r.anatomyRole === 'skirt'
      && r.label === 'SKIRT'
      && r.idleHint?.active
    ));
    const totalActiveSkirts = Object.values(partRoles).filter((r) => !r.isUnused && r.anatomyRole === 'skirt' && r.idleHint?.active).length;
    if (activeGenericSkirts.length >= 2 && totalActiveSkirts >= 3) {
      let minLegOrTorsoSlot = Infinity;
      for (const [, r] of Object.entries(partRoles)) {
        if (r.isUnused || !r.idleHint?.active) continue;
        if (['torso', 'l_thigh', 'r_thigh', 'l_shin', 'r_shin'].includes(r.anatomyRole) && r.label !== 'BELT') {
          const rn = Object.keys(partRoles).find((k) => partRoles[k] === r);
          const pUse = rn ? liveIndex.primaryUseOf(rn) : undefined;
          if (pUse && pUse.slotIndex < minLegOrTorsoSlot) minLegOrTorsoSlot = pUse.slotIndex;
        }
      }
      if (Number.isFinite(minLegOrTorsoSlot)) {
        for (const [rn, r] of activeGenericSkirts) {
          const pUse = liveIndex.primaryUseOf(rn);
          if (pUse && pUse.slotIndex < minLegOrTorsoSlot) {
            r.label = Math.abs(r.idleHint?.nx ?? 0) < 0.14 ? 'INNER HEM' : 'BK SKIRT';
          }
        }
      }
    }

    // Keep shared atlas aliases consistent after post-pass label refinements.
    for (const r of Object.values(partRoles)) {
      if (r.sharedAtlasAliasOf && partRoles[r.sharedAtlasAliasOf]) {
        const master = partRoles[r.sharedAtlasAliasOf];
        r.kind = master.kind;
        r.anatomyRole = master.anatomyRole;
        r.label = master.label;
        r.isCoreAnatomy = master.isCoreAnatomy;
      }
    }
  }

  const facing = input.vlmPatch?.facing ?? inferTemplateFacing(template, doc, world, coreBones, partBoundsByRegion);

  const partialProfile: TemplateRigProfile = {
    schemaVersion: 1,
    archetype,
    facing,
    idleAnimation,
    idleReferenceTime,
    coreBones,
    anchors: {},
    softChains: [],
    partRoles,
  };
  const handTopo = analyzeHandTopology({ template, doc, rigProfile: partialProfile, liveIndex });
  for (const [rn, info] of handTopo) {
    const role = partRoles[rn];
    if (!role || role.isUnused) continue;
    role.handGripRole = info.role;
    if (info.role === 'dual_grip_front' && !input.vlmPatch?.partRoles?.[rn]?.label && /\bHAND\b/u.test(role.label)) {
      const m = /^(.*)\bHAND\b(.*)$/u.exec(role.label.trim());
      if (m) {
        const prefix = m[1].trim();
        const suffix = m[2].trim();
        const nextBase = suffix ? `FINGERS ${suffix}` : 'FINGERS';
        role.label = sanitizeSlotLabel(labelWithPrefix(nextBase, prefix)) || role.label;
      }
    }
  }

  const softChains = detectCalibratedSoftChains(doc, world, coreBones, partRoles, centerX, spanX / 2);
  if (input.vlmPatch?.disabledSoftChainRegions?.length) {
    const disabled = new Set(input.vlmPatch.disabledSoftChainRegions);
    for (const chain of softChains) {
      if (chain.regions.some((r) => disabled.has(r))) chain.enabled = false;
    }
  }

  // Compute physical world anchors (`neckChinWorld`, `headRadiusWorld`, `groundWorldY`, `weaponGroups`).
  const anchors: TemplateRigAnchors = {
    groundWorldY: Math.round(minY * 100) / 100,
    weaponGroups: detectWeaponGroups(doc, world, partRoles),
  };
  const neckOrHeadBone = coreBones.neck ?? coreBones.head;
  if (neckOrHeadBone !== undefined && world[neckOrHeadBone]) {
    anchors.neckChinWorld = [
      Math.round(world[neckOrHeadBone].worldX * 100) / 100,
      Math.round(world[neckOrHeadBone].worldY * 100) / 100,
    ];
  }
  const headEntry = Object.entries(partRoles).find(([, r]) => r.kind === 'head' && !r.isUnused);
  if (headEntry) {
    const hb = partBoundsByRegion.get(headEntry[0]);
    if (hb) {
      anchors.headRadiusWorld = Math.round((Math.min(hb.width, hb.height) * 0.42) * 100) / 100;
      if (!anchors.neckChinWorld) {
        anchors.neckChinWorld = [Math.round(hb.cx * 100) / 100, Math.round((hb.minY + hb.height * 0.18) * 100) / 100];
      }
    }
  }

  // Preserve & refine `viewGroups` and per-part view / structureFamily fields from existing profile or VLM patch.
  const existingViewGroups = template.custom?.rigProfile?.viewGroups;
  const existingRoles = template.custom?.rigProfile?.partRoles;
  if (existingRoles) {
    for (const [rn, role] of Object.entries(partRoles)) {
      const prev = existingRoles[rn];
      if (!prev) continue;
      if (!role.view && prev.view) role.view = prev.view;
      if (!role.viewGroupId && prev.viewGroupId) role.viewGroupId = prev.viewGroupId;
      if (!role.structureFamily && prev.structureFamily) role.structureFamily = prev.structureFamily;
    }
  }
  if (input.vlmPatch?.partRoles) {
    for (const [rn, vlmRole] of Object.entries(input.vlmPatch.partRoles)) {
      const role = partRoles[rn];
      if (!role) continue;
      if (vlmRole.view) role.view = vlmRole.view;
      if (vlmRole.viewGroupId) role.viewGroupId = vlmRole.viewGroupId;
      if (vlmRole.structureFamily) role.structureFamily = vlmRole.structureFamily;
    }
  }
  let mergedViewGroups: TemplateViewGroup[] | undefined = existingViewGroups
    ? existingViewGroups.map((g) => ({ ...g, coveredRegions: [...g.coveredRegions] }))
    : undefined;
  if (mergedViewGroups && input.vlmPatch?.viewGroups?.length) {
    const patchById = new Map(input.vlmPatch.viewGroups.map((vg) => [vg.id, vg]));
    mergedViewGroups = mergedViewGroups
      .filter((g) => !(g.role !== 'primary' && patchById.get(g.id)?.dropAsCompanion))
      .map((g) => {
        const vp = patchById.get(g.id);
        if (!vp) return g;
        return {
          ...g,
          view: vp.view,
          ...(vp.facing ? { facing: vp.facing } : {}),
          ...(vp.label ? { label: vp.label } : {}),
          ...(vp.role && g.role !== 'primary' ? { role: vp.role } : {}),
          source: 'vlm-assisted' as const,
        };
      });
    for (const g of mergedViewGroups) {
      for (const rn of g.coveredRegions) {
        const role = partRoles[rn];
        if (!role) continue;
        if (!input.vlmPatch.partRoles?.[rn]?.viewGroupId) role.viewGroupId = g.id;
        if (!input.vlmPatch.partRoles?.[rn]?.view) role.view = g.view;
      }
    }
  }

  // Keep meshSetupPointsInBone referenced for rigid weapon mesh verification if needed in future.
  void meshSetupPointsInBone;

  return {
    schemaVersion: 1,
    archetype,
    facing,
    idleAnimation,
    idleReferenceTime,
    coreBones,
    anchors,
    softChains,
    partRoles,
    ...(mergedViewGroups?.length ? { viewGroups: mergedViewGroups } : {}),
    calibratedBy: input.vlmPatch ? 'vlm-assisted' : 'auto-topology',
  };
}

function markSwitchAlternatesAndIdleHints(
  partRoles: Record<string, TemplatePartRoleEntry>,
  partBoundsByRegion: ReadonlyMap<string, AttachmentWorldBounds>,
  activeIdleRegions: ReadonlySet<string>,
  normX: (wx: number) => number,
  normY: (wy: number) => number,
  vlmRoles?: Record<string, { label?: string }>,
): void {
  const bySwitchGroup = new Map<string, string[]>();
  for (const [regionName, role] of Object.entries(partRoles)) {
    if (role.isUnused) continue;
    const b = partBoundsByRegion.get(regionName);
    const active = activeIdleRegions.has(regionName);
    if (b) {
      role.idleHint = {
        nx: Math.round(normX(b.cx) * 1000) / 1000,
        ny: Math.round(normY(b.cy) * 1000) / 1000,
        active,
      };
    } else {
      role.idleHint = { nx: 0, ny: 0.5, active: false };
    }
    if (role.switchGroup && !role.sharedAtlasAliasOf) {
      const list = bySwitchGroup.get(role.switchGroup);
      if (list) list.push(regionName);
      else bySwitchGroup.set(role.switchGroup, [regionName]);
    }
  }

  // Within any multi-attachment switch slot that has an active idle region, prefix inactive same-label siblings with `ALT `.
  for (const members of bySwitchGroup.values()) {
    const hasActive = members.some((r) => activeIdleRegions.has(r));
    if (!hasActive) continue;
    for (const r of members) {
      if (activeIdleRegions.has(r) || vlmRoles?.[r]?.label) continue;
      const role = partRoles[r];
      if (!role || role.kind === 'weapon' || role.kind === 'mount' || role.kind === 'effect') continue;
      if (!role.label.startsWith('ALT ') && !role.label.startsWith('BK ')) {
        role.label = labelWithPrefix(role.label, 'ALT');
      }
    }
  }

  for (const role of Object.values(partRoles)) {
    if (role.sharedAtlasAliasOf && partRoles[role.sharedAtlasAliasOf]) {
      role.label = partRoles[role.sharedAtlasAliasOf].label;
    }
  }
}

/**
 * Derives `kinds` and `labels` maps directly from a `TemplateRigProfile` for backward-compatible storage in `CustomTemplateInfo`.
 * `labels` is intentionally kept empty (`{}`) because `slotLabelOf` already reads `rigProfile.partRoles[*].label`
 * directly — keeping `custom.labels` strictly for explicit user-typed overrides so `TemplateEditor` placeholders,
 * spatial audit, and `disambiguateDuplicateLabels` remain active.
 */
export function projectRulesFromRigProfile(
  template: StaticTemplate,
  profile: TemplateRigProfile,
): {
  kinds: Record<string, TemplatePartKind>;
  labels: Record<string, string>;
  idleAnimation: string;
  idleReferenceTime: number;
  faces: 'right' | 'left' | 'other';
} {
  const kinds: Record<string, TemplatePartKind> = {};
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    const role = profile.partRoles[part.regionName];
    kinds[part.regionName] = role?.kind ?? 'effect';
  }
  return {
    kinds,
    labels: {},
    idleAnimation: profile.idleAnimation,
    idleReferenceTime: profile.idleReferenceTime,
    faces: profile.facing === 'front' ? 'other' : profile.facing,
  };
}
