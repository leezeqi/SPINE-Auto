// Automatic semantic rig profiler for SA / Spine 3.8.75 skeletons, plus a curated 205张让 preset.
import type { SkelDoc } from '../skel/codec.ts';
import { setupWorldTransforms } from '../skel/pose.ts';
import {
  animationDuration,
  BONE_ROTATE,
  BONE_TRANSLATE,
  FPS,
  normalizeAngleDeg,
  sampleAnimationLocalDeltas,
} from '../skel/timeline.ts';
import type { AnchorBinding, BoneEnvelope, ChainKind, CoreBoneRole, RigProfile, SecondaryChain } from './types.ts';

const HIDDEN_SLOT_RE = /^(?:niao\/|jian\d*|tx_|efx_|fx_|effect|guang|huo|yingzi)/iu;
const ANCHOR_NAMES: Record<string, 'head' | 'center' | 'role'> = {
  HeadPosiAnim: 'head',
  BoxCenterAnim: 'center',
  RolePosiAnim: 'role',
};

function findBoneIndex(doc: SkelDoc, names: readonly string[]): number | undefined {
  for (const name of names) {
    const idx = doc.bones.findIndex((b) => (b.name ?? '').toLowerCase() === name.toLowerCase());
    if (idx >= 0) return idx;
  }
  return undefined;
}

function findBoneByPattern(doc: SkelDoc, re: RegExp, exclude = new Set<number>()): number | undefined {
  const idx = doc.bones.findIndex((b, i) => !exclude.has(i) && re.test(b.name ?? ''));
  return idx >= 0 ? idx : undefined;
}

function descendantsOf(doc: SkelDoc, rootIdx: number): Set<number> {
  const set = new Set<number>([rootIdx]);
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < doc.bones.length; i += 1) {
      if (!set.has(i) && set.has(doc.bones[i].parent)) {
        set.add(i);
        changed = true;
      }
    }
  }
  return set;
}

function childrenMap(doc: SkelDoc): Map<number, number[]> {
  const map = new Map<number, number[]>();
  for (let i = 0; i < doc.bones.length; i += 1) {
    const p = doc.bones[i].parent;
    if (p < 0) continue;
    const list = map.get(p) ?? [];
    list.push(i);
    map.set(p, list);
  }
  return map;
}

function followLinearChain(start: number, children: Map<number, number[]>, blocked: Set<number>): number[] {
  const chain: number[] = [];
  let curr = start;
  while (curr >= 0 && !blocked.has(curr)) {
    chain.push(curr);
    const next = (children.get(curr) ?? []).filter((c) => !blocked.has(c));
    if (next.length !== 1) break;
    curr = next[0];
  }
  return chain;
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Computes P5-P95 rotation/translation envelopes from existing animations of the template. */
export function computeBoneEnvelopes(doc: SkelDoc): Record<number, BoneEnvelope> {
  const rots = new Map<number, number[]>();
  const txs = new Map<number, number[]>();
  const tys = new Map<number, number[]>();

  for (const anim of doc.animations) {
    const dur = Math.max(0.05, animationDuration(anim));
    const steps = Math.max(4, Math.min(60, Math.ceil(dur * 15)));
    for (let s = 0; s <= steps; s += 1) {
      const t = (dur * s) / steps;
      const locals = sampleAnimationLocalDeltas(doc, anim, t);
      for (const bt of anim.bones) {
        const l = locals[bt.bone];
        if (!l) continue;
        if (bt.timelines.some((tl) => tl.type === BONE_ROTATE)) {
          const arr = rots.get(bt.bone) ?? [];
          arr.push(normalizeAngleDeg(l.rotate));
          rots.set(bt.bone, arr);
        }
        if (bt.timelines.some((tl) => tl.type === BONE_TRANSLATE)) {
          const ax = txs.get(bt.bone) ?? [];
          const ay = tys.get(bt.bone) ?? [];
          ax.push(l.x);
          ay.push(l.y);
          txs.set(bt.bone, ax);
          tys.set(bt.bone, ay);
        }
      }
    }
  }

  const out: Record<number, BoneEnvelope> = {};
  for (let i = 0; i < doc.bones.length; i += 1) {
    const r = (rots.get(i) ?? [0]).sort((a, b) => a - b);
    const tx = (txs.get(i) ?? [0]).sort((a, b) => a - b);
    const ty = (tys.get(i) ?? [0]).sort((a, b) => a - b);
    out[i] = {
      boneIndex: i,
      rotMin: r[0],
      rotMax: r[r.length - 1],
      rotP05: quantile(r, 0.05),
      rotP95: quantile(r, 0.95),
      txMin: tx[0],
      txMax: tx[tx.length - 1],
      tyMin: ty[0],
      tyMax: ty[ty.length - 1],
    };
  }
  return out;
}

function classifyChainKind(doc: SkelDoc, bones: number[], weaponRoot?: number): ChainKind {
  const names = bones.map((i) => (doc.bones[i].name ?? '').toLowerCase());
  if (weaponRoot !== undefined && doc.bones[bones[0]].parent === weaponRoot) return 'weapon_tail';
  if (names.some((n) => /fuchen|wuqi|weapon|sui|ying/u.test(n))) return 'weapon_tail';
  if (names.some((n) => /toufa|fa\d|hair|bianzi/u.test(n))) return 'hair';
  if (names.some((n) => /xiu|sleeve/u.test(n))) return 'sleeve';
  if (names.some((n) => /qun|xiabai|qiandang|pifeng|robe|skirt/u.test(n))) return 'robe';
  return 'ribbon';
}

function defaultPhysicsForKind(kind: ChainKind): Pick<SecondaryChain, 'stiffness' | 'damping' | 'gravity' | 'lagGain' | 'maxAngleDeg'> {
  switch (kind) {
    case 'weapon_tail': return { stiffness: 0.28, damping: 0.24, gravity: 0.35, lagGain: 1.0, maxAngleDeg: 28 };
    case 'hair': return { stiffness: 0.36, damping: 0.28, gravity: 0.25, lagGain: 0.85, maxAngleDeg: 22 };
    case 'sleeve': return { stiffness: 0.42, damping: 0.32, gravity: 0.3, lagGain: 0.75, maxAngleDeg: 20 };
    case 'robe': return { stiffness: 0.45, damping: 0.34, gravity: 0.4, lagGain: 0.7, maxAngleDeg: 18 };
    default: return { stiffness: 0.32, damping: 0.26, gravity: 0.25, lagGain: 0.9, maxAngleDeg: 24 };
  }
}

function buildAnchors(doc: SkelDoc, roles: Partial<Record<CoreBoneRole, number>>): AnchorBinding[] {
  const world = setupWorldTransforms(doc);
  const anchors: AnchorBinding[] = [];
  doc.bones.forEach((bone, i) => {
    const kind = bone.name ? ANCHOR_NAMES[bone.name] : undefined;
    if (!kind) return;
    const driver = kind === 'head'
      ? (roles.head ?? roles.chest ?? roles.torso ?? roles.pelvis ?? 0)
      : kind === 'center'
        ? (roles.torso ?? roles.pelvis ?? 0)
        : (roles.pelvis ?? 0);
    anchors.push({
      boneIndex: i,
      name: bone.name!,
      driverBoneIndex: driver,
      offsetX: world[i].worldX - world[driver].worldX,
      offsetY: world[i].worldY - world[driver].worldY,
      kind,
    });
  });
  return anchors;
}

/** High-precision curated RigProfile for built-in 205张让 (66 bones, 29 slots). */
function buildZhangRang205Profile(doc: SkelDoc, templateId: string): RigProfile | null {
  if (doc.bones.length !== 66) return null;
  if (doc.bones[17]?.name !== 'tou' || doc.bones[35]?.name !== 'fuchen1' || doc.bones[2]?.name !== 'shen') return null;

  const world = setupWorldTransforms(doc);
  const roles: Partial<Record<CoreBoneRole, number>> = {
    root: 0,
    pelvis: 1,       // bone2
    torso: 2,        // shen
    chest: 15,       // shen2
    neck: 16,        // shen3
    head: 17,        // tou
    l_upper_arm: 24, // zdabi (front/left arm)
    l_forearm: 25,   // zxiaobi
    l_hand: 34,      // zshou
    r_upper_arm: 27, // ydabi (back/right arm)
    r_forearm: 30,   // yxiaobi
    r_hand: 57,      // yshou
    l_thigh: 58,     // zdatui
    l_shin: 59,      // zxiaotui
    l_foot: 60,      // zjiao
    l_toe: 61,       // zjiao2
    r_thigh: 44,     // ydatui
    r_shin: 55,      // yxiaotui
    r_foot: 56,      // yjiao
    r_toe: 62,       // yjiao2
    weapon_root: 35, // fuchen1
    weapon_tip: 36,  // fuchen2
  };

  const secondaryChains: SecondaryChain[] = [
    { id: 'fuchen_tail', label: '拂尘尾毛', kind: 'weapon_tail', bones: [37, 38, 39, 40, 41, 42, 43], stiffness: 0.24, damping: 0.22, gravity: 0.35, lagGain: 1.1, maxAngleDeg: 24 },
    { id: 'skirt_front', label: '前挡裙摆', kind: 'robe', bones: [3, 4, 5, 6], stiffness: 0.45, damping: 0.35, gravity: 0.45, lagGain: 0.72, maxAngleDeg: 18 },
    { id: 'skirt_front_in', label: '内衬前摆', kind: 'robe', bones: [28, 29, 53], stiffness: 0.48, damping: 0.36, gravity: 0.45, lagGain: 0.65, maxAngleDeg: 16 },
    { id: 'skirt_back', label: '后裙摆', kind: 'robe', bones: [7, 8, 9, 10], stiffness: 0.44, damping: 0.34, gravity: 0.42, lagGain: 0.75, maxAngleDeg: 18 },
    { id: 'skirt_side', label: '侧裙摆', kind: 'robe', bones: [11, 12, 13, 14], stiffness: 0.44, damping: 0.34, gravity: 0.42, lagGain: 0.75, maxAngleDeg: 18 },
    { id: 'hair_back', label: '后发束', kind: 'hair', bones: [18, 19, 20], stiffness: 0.36, damping: 0.28, gravity: 0.25, lagGain: 0.85, maxAngleDeg: 22 },
    { id: 'hair_front', label: '前发束', kind: 'hair', bones: [21, 22, 23], stiffness: 0.38, damping: 0.30, gravity: 0.22, lagGain: 0.78, maxAngleDeg: 20 },
    { id: 'sleeve_l', label: '前袖垂片', kind: 'sleeve', bones: [26, 33], stiffness: 0.42, damping: 0.32, gravity: 0.35, lagGain: 0.75, maxAngleDeg: 20 },
    { id: 'sleeve_r', label: '后袖垂片', kind: 'sleeve', bones: [31, 32], stiffness: 0.42, damping: 0.32, gravity: 0.35, lagGain: 0.75, maxAngleDeg: 20 },
  ];

  const hiddenSlotNames = ['niao/houchibang_1', 'niao/shenti', 'niao/qianchibang_1', 'jian1', 'jian2', 'jian43'];
  const hiddenBoneIndices = [45, 46, 47, 48, 49, 50, 51, 52, 54]; // bird rig + additive sword fx
  const groundY = Math.min(world[61].worldY, world[62].worldY);

  return {
    schemaVersion: 'rig-profile-1',
    templateId,
    skeletonHash: doc.hash,
    skeletonVersion: doc.version,
    fps: doc.nonessential?.fps || FPS,
    facing: 'right',
    groundY,
    characterHeight: Math.max(80, world[63].worldY - groundY),
    pelvisHeight: Math.max(20, world[1].worldY - groundY),
    roles,
    anchors: buildAnchors(doc, roles),
    secondaryChains,
    hiddenSlotNames,
    hiddenBoneIndices,
    envelopes: computeBoneEnvelopes(doc),
    notes: ['已应用内置 205张让 精确骨架画像（66骨 / 拂尘7节尾链 / 4条裙摆 / 2束头发 / 2条衣袖 / 鸟与剑光隐藏保护 / 3个SA挂点骨）'],
    confirmedByUser: true,
  };
}

/** Auto-detects a best-effort semantic RigProfile for any Spine 3.8.75 character skeleton. */
export function buildAutoRigProfile(doc: SkelDoc, templateId: string): RigProfile {
  const curated = buildZhangRang205Profile(doc, templateId);
  if (curated) return curated;

  const world = setupWorldTransforms(doc);
  const children = childrenMap(doc);
  const used = new Set<number>([0]);
  const roles: Partial<Record<CoreBoneRole, number>> = { root: 0 };
  const notes: string[] = [];

  const hiddenSlotNames = doc.slots
    .filter((s) => s.attachment === 0 || HIDDEN_SLOT_RE.test(s.name ?? ''))
    .map((s) => s.name ?? '')
    .filter(Boolean);
  const hiddenBoneIndices = new Set<number>();
  for (const s of doc.slots) {
    if (HIDDEN_SLOT_RE.test(s.name ?? '') && s.bone > 0) {
      for (const b of descendantsOf(doc, s.bone)) {
        if (b !== 0) hiddenBoneIndices.add(b);
      }
    }
  }
  doc.bones.forEach((b, i) => {
    if (i > 0 && world[i].worldY < -150) {
      for (const d of descendantsOf(doc, i)) hiddenBoneIndices.add(d);
    }
  });
  for (const hb of hiddenBoneIndices) used.add(hb);
  // Reserve SA anchor bones from core role/chain guessing.
  doc.bones.forEach((b, i) => {
    if (b.name && ANCHOR_NAMES[b.name]) used.add(i);
  });

  const assign = (role: CoreBoneRole, idx: number | undefined) => {
    if (idx !== undefined && idx >= 0 && !hiddenBoneIndices.has(idx)) {
      roles[role] = idx;
      used.add(idx);
    }
  };

  assign('pelvis', findBoneIndex(doc, ['bone2', 'hip', 'hips', 'pelvis', 'all', 'yaodai', 'z_yaodai']) ?? findBoneByPattern(doc, /pelvis|hip|yaodai|^bone2$/iu, used));
  assign('torso', findBoneIndex(doc, ['shen', 'body', 'torso', 'z_body', 'z_body1', 'spine']) ?? findBoneByPattern(doc, /^shen$|body|torso|spine/iu, used));
  assign('chest', findBoneIndex(doc, ['shen2', 'chest', 'z_body2', 'spine2']) ?? findBoneByPattern(doc, /shen2|chest|body2|spine2/iu, used));
  assign('neck', findBoneIndex(doc, ['shen3', 'neck', 'bozi']) ?? findBoneByPattern(doc, /shen3|neck|bozi/iu, used));
  assign('head', findBoneIndex(doc, ['tou', 'head', 'z_tou']) ?? findBoneByPattern(doc, /^tou$|head|tou$/iu, used));

  assign('l_upper_arm', findBoneIndex(doc, ['zdabi', 'z_zuoshangbi', 'zuoshangbi', 'l_arm', 'left_arm']) ?? findBoneByPattern(doc, /zdabi|zuoshangbi|l_upper|arm_l/iu, used));
  assign('l_forearm', findBoneIndex(doc, ['zxiaobi', 'z_zuoxiabi', 'zuoxiabi', 'l_forearm']) ?? findBoneByPattern(doc, /zxiaobi|zuoxiabi|forearm_l/iu, used));
  assign('l_hand', findBoneIndex(doc, ['zshou', 'z_zuoshou', 'z_zuoshou1', 'zuoshou', 'l_hand']) ?? findBoneByPattern(doc, /zshou|zuoshou|hand_l/iu, used));

  assign('r_upper_arm', findBoneIndex(doc, ['ydabi', 'z_youshangbi', 'youshangbi', 'r_arm', 'right_arm']) ?? findBoneByPattern(doc, /ydabi|youshangbi|r_upper|arm_r/iu, used));
  assign('r_forearm', findBoneIndex(doc, ['yxiaobi', 'z_youxiabi', 'youxiabi', 'r_forearm']) ?? findBoneByPattern(doc, /yxiaobi|youxiabi|forearm_r/iu, used));
  assign('r_hand', findBoneIndex(doc, ['yshou', 'z_youshou', 'z_youshou1', 'youshou', 'r_hand']) ?? findBoneByPattern(doc, /yshou|youshou|hand_r/iu, used));

  assign('l_thigh', findBoneIndex(doc, ['zdatui', 'zuodatui', 'z_zuodatui', 'l_thigh']) ?? findBoneByPattern(doc, /zdatui|zuodatui|thigh_l/iu, used));
  assign('l_shin', findBoneIndex(doc, ['zxiaotui', 'zuoxiaotui', 'z_zuoxiaotui', 'l_shin']) ?? findBoneByPattern(doc, /zxiaotui|zuoxiaotui|shin_l/iu, used));
  assign('l_foot', findBoneIndex(doc, ['zjiao', 'zuojiao', 'z_zuojiao', 'l_foot']) ?? findBoneByPattern(doc, /zjiao$|zuojiao|foot_l/iu, used));
  assign('l_toe', findBoneIndex(doc, ['zjiao2', 'l_toe']));

  assign('r_thigh', findBoneIndex(doc, ['ydatui', 'youdatui', 'z_youdatui', 'r_thigh']) ?? findBoneByPattern(doc, /ydatui|youdatui|thigh_r/iu, used));
  assign('r_shin', findBoneIndex(doc, ['yxiaotui', 'youxiaotui', 'z_youxiaotui', 'r_shin']) ?? findBoneByPattern(doc, /yxiaotui|youxiaotui|shin_r/iu, used));
  assign('r_foot', findBoneIndex(doc, ['yjiao', 'youjiao', 'z_youjiao', 'r_foot']) ?? findBoneByPattern(doc, /yjiao$|youjiao|foot_r/iu, used));
  assign('r_toe', findBoneIndex(doc, ['yjiao2', 'r_toe']));

  const weaponIdx = findBoneIndex(doc, ['wuqi', 'weapon', 'fuchen1', 'dao', 'jian', 'qiang', 'fu', 'gong'])
    ?? findBoneByPattern(doc, /wuqi|weapon|fuchen1|dao1|qiang1|shanzi/iu, used);
  assign('weapon_root', weaponIdx);
  if (weaponIdx !== undefined) {
    const wKids = (children.get(weaponIdx) ?? []).filter((k) => !used.has(k));
    if (wKids.length >= 1) assign('weapon_tip', wKids[0]);
  }

  // Remaining unassigned chains of length >= 2 become secondary physics chains.
  const secondaryChains: SecondaryChain[] = [];
  const inChain = new Set<number>();
  for (let i = 1; i < doc.bones.length; i += 1) {
    if (used.has(i) || inChain.has(i)) continue;
    const parent = doc.bones[i].parent;
    if (parent >= 0 && !used.has(parent) && !inChain.has(parent)) continue;
    const chain = followLinearChain(i, children, used);
    if (chain.length < 2) continue;
    chain.forEach((b) => inChain.add(b));
    const kind = classifyChainKind(doc, chain, roles.weapon_root);
    secondaryChains.push({
      id: `chain_${doc.bones[chain[0]].name ?? chain[0]}_${secondaryChains.length + 1}`,
      label: doc.bones[chain[0]].name ?? `链${secondaryChains.length + 1}`,
      kind,
      bones: chain,
      ...defaultPhysicsForKind(kind),
    });
  }

  const headY = roles.head !== undefined ? world[roles.head].worldY + 45 : Math.max(120, doc.y + doc.height);
  const footYs = [roles.l_foot, roles.r_foot, roles.l_toe, roles.r_toe]
    .filter((i): i is number => i !== undefined)
    .map((i) => world[i].worldY);
  const groundY = footYs.length ? Math.min(...footYs) : 0;
  const pelvisHeight = roles.pelvis !== undefined ? Math.max(20, world[roles.pelvis].worldY - groundY) : Math.max(30, headY * 0.45);

  const missing = (['pelvis', 'torso', 'head', 'l_upper_arm', 'l_forearm', 'r_upper_arm', 'r_forearm'] as CoreBoneRole[])
    .filter((r) => roles[r] === undefined);
  if (missing.length) notes.push(`自动识别缺失核心骨：${missing.join('、')}，建议在「骨架标定」中手动点选确认。`);
  else notes.push(`自动识别完成：${Object.keys(roles).length} 个核心角色骨，${secondaryChains.length} 条次级物理链。`);

  // Guess facing from weapon or foot/head x offset.
  const facing: 'right' | 'left' = 'right';

  return {
    schemaVersion: 'rig-profile-1',
    templateId,
    skeletonHash: doc.hash,
    skeletonVersion: doc.version,
    fps: doc.nonessential?.fps || FPS,
    facing,
    groundY,
    characterHeight: Math.max(60, headY - groundY),
    pelvisHeight,
    roles,
    anchors: buildAnchors(doc, roles),
    secondaryChains,
    hiddenSlotNames,
    hiddenBoneIndices: [...hiddenBoneIndices].sort((a, b) => a - b),
    envelopes: computeBoneEnvelopes(doc),
    notes,
    confirmedByUser: false,
  };
}
