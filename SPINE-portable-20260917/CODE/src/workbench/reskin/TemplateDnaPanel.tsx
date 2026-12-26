import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Clock, Dna, Eye, GitBranch, Layers, RotateCcw, ShieldAlert, ShieldCheck, Split } from 'lucide-react';
import type {
  CompanionKind,
  DnaEntityOwnerKind,
  DnaOwnerOverrideEntry,
  DnaReferenceSampleInput,
  EntityPresenceMode,
  PrimaryPostureKind,
  ReskinCompanionPolicy,
  TemplateDnaUserOverrides,
  TemplateDnaV23,
  WeaponGroupRelation,
  WeaponUnitStrategy,
} from '../../modules/reskin/core/templateDna.ts';
import type { SkelDoc } from '../../modules/reskin/skel/codec.ts';
import { refString } from '../../modules/reskin/skel/codec.ts';
import type { AnimationSamplingMode } from '../../modules/reskin/skel/sampleTime.ts';

export type { DnaEntityOwnerKind, DnaOwnerOverrideEntry };

export type DnaAnimationOption = {
  name: string;
  durationMicros: number;
};

type Props = {
  dna: TemplateDnaV23;
  overrides: TemplateDnaUserOverrides | undefined;
  animations?: readonly DnaAnimationOption[];
  doc?: SkelDoc | null;
  allRegionNames?: readonly string[];
  disabled?: boolean;
  onChangeOverrides: (next: TemplateDnaUserOverrides | undefined) => void;
};

const POSTURE_TEXT: Record<PrimaryPostureKind, string> = {
  grounded_normal: '常规站立接地',
  floating_airborne: '腾空悬浮（去地线保护）',
  mounted_straddle: '骑乘跨坐姿态',
  pure_creature: '纯四足 / 异兽主体',
};

const PRESENCE_TEXT: Record<EntityPresenceMode, string> = {
  resident: '待机常驻',
  intermittent: '动作间歇显露',
  skill_summoned: '技能召唤显露',
  unused: '未激活',
};

const COMPANION_KIND_TEXT: Record<CompanionKind, string> = {
  phantom_avatar: '半身法相',
  mount: '骑乘坐骑',
  pet_bird: '伴飞灵禽',
  floating_construct: '悬浮机关',
  pure_creature: '独立生物',
};

const COMPANION_POLICY_TEXT: Record<ReskinCompanionPolicy, string> = {
  redesign: '全新造型重绘',
  harmonize: '仅同调换色',
  hide: '隐藏副主体',
};

const RELATION_TEXT: Record<WeaponGroupRelation, string> = {
  single: '单件武器',
  independent: '独立双兵/刀盾',
  composite: '同骨拼接组合',
  state_swap: '动作状态切换',
  mirrored: '左右镜像双持',
  articulated: '枢轴机械咬合',
  chain: '刚头重复锁链',
};

const STRATEGY_TEXT: Record<WeaponUnitStrategy, string> = {
  rigid_free_reshape: '刚性自由换形',
  mesh_preserving_repaint: '保网格与形变重绘',
  repeating_chain_tile: '重复链环 1:1 重绘',
  keep_original: '保留原贴图',
};

const SAMPLING_MODE_TEXT: Record<AnimationSamplingMode, string> = {
  continuous: '常规连续时刻',
  setup_pose: '初始绑定姿 (Setup)',
  at_key: '关键帧生效态',
  before_key: '切换前一瞬',
  after_key: '切换后稳定态',
  animation_end: '动作最末帧',
};

const GATE_FAILURE_TEXT: Record<string, string> = {
  'not-rigid-grip': '多骨弯曲蒙皮',
  'deforming-mesh': '含非零形变帧',
  'linked-mesh': 'LinkedMesh 共享几何',
  'static-unmounted': '未挂载',
};

type OwnerSelectValue =
  | 'auto'
  | 'primary'
  | 'companion:phantom_avatar'
  | 'companion:mount'
  | 'companion:pet_bird'
  | 'companion:floating_construct'
  | 'companion:pure_creature'
  | 'weapon'
  | 'effect';

const OWNER_SELECT_OPTIONS: ReadonlyArray<{ value: OwnerSelectValue; label: string }> = [
  { value: 'auto', label: '自动推断（默认）' },
  { value: 'primary', label: '本体角色 (primary)' },
  { value: 'companion:phantom_avatar', label: '副主体 · 半身法相' },
  { value: 'companion:mount', label: '副主体 · 骑乘坐骑' },
  { value: 'companion:pet_bird', label: '副主体 · 伴飞灵禽' },
  { value: 'companion:floating_construct', label: '副主体 · 悬浮机关' },
  { value: 'companion:pure_creature', label: '副主体 · 独立生物' },
  { value: 'weapon', label: '武器轨道 (weapon)' },
  { value: 'effect', label: '特效图层 (effect)' },
];

type RegionFilterTab = 'all' | 'overridden' | 'primary' | 'companion' | 'weapon' | 'effect';

function encodeOwnerSelectValue(entry: DnaOwnerOverrideEntry | undefined): OwnerSelectValue {
  if (!entry) return 'auto';
  if (entry.owner === 'companion') {
    const kind = entry.companionKind ?? 'mount';
    return `companion:${kind}`;
  }
  return entry.owner;
}

function decodeOwnerSelectValue(val: OwnerSelectValue): DnaOwnerOverrideEntry | null {
  if (val === 'auto') return null;
  if (val.startsWith('companion:')) {
    const companionKind = val.slice('companion:'.length) as CompanionKind;
    return { owner: 'companion', companionKind };
  }
  return { owner: val as DnaEntityOwnerKind };
}

function makeReferenceSample(
  animation: string,
  seconds: number,
  samplingMode: AnimationSamplingMode = 'continuous',
): DnaReferenceSampleInput {
  const cleanSec = Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) / 1000 : 0;
  return {
    animation,
    sourceTimeSeconds: cleanSec,
    timeSeconds: cleanSec,
    samplingMode,
  };
}

function readSampleSeconds(sample: DnaReferenceSampleInput | undefined, fallback: number): number {
  if (!sample) return fallback;
  if (typeof sample.sourceTimeSeconds === 'number' && Number.isFinite(sample.sourceTimeSeconds)) {
    return sample.sourceTimeSeconds;
  }
  if (typeof sample.timeSeconds === 'number' && Number.isFinite(sample.timeSeconds)) {
    return sample.timeSeconds;
  }
  return fallback;
}

function pruneEmptyOverrides(raw: TemplateDnaUserOverrides): TemplateDnaUserOverrides | undefined {
  const next: TemplateDnaUserOverrides = {};
  if (raw.primaryPosture) next.primaryPosture = raw.primaryPosture;
  if (raw.primaryReferenceSample) next.primaryReferenceSample = raw.primaryReferenceSample;
  if (raw.forcedSkipRegions && raw.forcedSkipRegions.length > 0) next.forcedSkipRegions = [...raw.forcedSkipRegions];

  if (raw.companionOverrides) {
    const compEntries = Object.entries(raw.companionOverrides).filter(([, v]) => v && Object.keys(v).length > 0);
    if (compEntries.length > 0) next.companionOverrides = Object.fromEntries(compEntries);
  }
  if (raw.weaponGroupOverrides) {
    const wgEntries = Object.entries(raw.weaponGroupOverrides)
      .map(([gid, ov]): [string, NonNullable<TemplateDnaUserOverrides['weaponGroupOverrides']>[string]] | null => {
        if (!ov) return null;
        const clean = { ...ov };
        if (clean.unitStrategies && Object.keys(clean.unitStrategies).length === 0) delete clean.unitStrategies;
        return Object.keys(clean).length > 0 ? [gid, clean] : null;
      })
      .filter((x): x is [string, NonNullable<TemplateDnaUserOverrides['weaponGroupOverrides']>[string]] => x !== null);
    if (wgEntries.length > 0) next.weaponGroupOverrides = Object.fromEntries(wgEntries);
  }
  if (raw.sharedLrSplits && Object.keys(raw.sharedLrSplits).length > 0) {
    next.sharedLrSplits = { ...raw.sharedLrSplits };
  }
  if (raw.boneSubtreeOverrides && Object.keys(raw.boneSubtreeOverrides).length > 0) {
    next.boneSubtreeOverrides = { ...raw.boneSubtreeOverrides };
  }
  if (raw.regionOwnerOverrides && Object.keys(raw.regionOwnerOverrides).length > 0) {
    next.regionOwnerOverrides = { ...raw.regionOwnerOverrides };
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function hasActiveDnaOverrides(overrides: TemplateDnaUserOverrides | undefined): boolean {
  return Boolean(overrides && pruneEmptyOverrides(overrides));
}

type DetectedSubtreeCandidate = {
  boneIndex: number;
  boneName: string;
  boneKey: string;
  depth: number;
  slotCount: number;
  sampleRegions: string[];
  currentOwnerBadge: string;
};

export function TemplateDnaPanel({
  dna,
  overrides,
  animations,
  doc,
  allRegionNames,
  disabled = false,
  onChangeOverrides,
}: Props) {
  const [expanded, setExpanded] = useState(true);
  const [ownershipTab, setOwnershipTab] = useState<'subtree' | 'region'>('subtree');
  const [boneQuery, setBoneQuery] = useState('');
  const [regionQuery, setRegionQuery] = useState('');
  const [regionFilter, setRegionFilter] = useState<RegionFilterTab>('all');
  const [showAllRegions, setShowAllRegions] = useState(false);

  const extOverrides = overrides;
  const hasOverrides = hasActiveDnaOverrides(overrides);

  const vis = dna.visibility;
  const deadCount = vis.staticUnreferencedRegions.length + vis.staticUnmountedRegions.length;
  const occludedCount = vis.sampledOccludedRegions.length;
  const transparentCount = vis.sampledTransparentRegions.length;
  const activeVisibleCount = vis.visibleResidentRegions.length + vis.visibleIntermittentRegions.length;
  const primaryRef = dna.primaryEntity.activation.referenceFrame;

  const animationOptions = useMemo(() => {
    const byName = new Map<string, number>();
    for (const anim of animations ?? []) {
      byName.set(anim.name, Math.max(0, Math.round((anim.durationMicros / 1_000_000) * 1000) / 1000));
    }
    if (doc) {
      for (const anim of doc.animations) {
        if (anim.name && !byName.has(anim.name)) byName.set(anim.name, 10);
      }
    }
    const ensure = (name: string | undefined, dur: number) => {
      if (name && !byName.has(name)) byName.set(name, Math.max(0, Math.round(dur * 1000) / 1000));
    };
    ensure(primaryRef.sampleTime.animation, primaryRef.sampleTime.durationSeconds);
    for (const a of dna.primaryEntity.activation.activeAnimations) ensure(a, 10);
    for (const comp of dna.companions) {
      ensure(comp.activation.referenceFrame.sampleTime.animation, comp.activation.referenceFrame.sampleTime.durationSeconds);
      for (const a of comp.activation.activeAnimations) ensure(a, 10);
    }
    return [...byName.entries()].map(([name, maxSeconds]) => ({ name, maxSeconds }));
  }, [animations, doc, dna, primaryRef]);

  const durationOfAnim = (animName: string): number => {
    const hit = animationOptions.find((a) => a.name === animName);
    return hit && hit.maxSeconds > 0 ? hit.maxSeconds : 120;
  };

  const regionOwnerLookup = useMemo(() => {
    const map = new Map<string, { kind: DnaEntityOwnerKind | 'dead'; badge: string }>();
    for (const r of dna.primaryEntity.regions) {
      map.set(r, { kind: 'primary', badge: '本体角色' });
    }
    for (const comp of dna.companions) {
      const badge = `副主体 · ${COMPANION_KIND_TEXT[comp.kind]} (${comp.label})`;
      for (const r of comp.regions) {
        map.set(r, { kind: 'companion', badge });
      }
    }
    for (const wg of dna.weaponGroups) {
      for (const u of wg.units) {
        map.set(u.regionName, { kind: 'weapon', badge: `武器 (${wg.label})` });
      }
    }
    for (const r of dna.effectRegions) {
      if (!map.has(r)) map.set(r, { kind: 'effect', badge: '特效图层' });
    }
    for (const r of [...vis.staticUnmountedRegions, ...vis.staticUnreferencedRegions]) {
      if (!map.has(r)) map.set(r, { kind: 'dead', badge: '未挂载/废片' });
    }
    return map;
  }, [dna, vis.staticUnmountedRegions, vis.staticUnreferencedRegions]);

  const subtreeCandidates = useMemo((): DetectedSubtreeCandidate[] => {
    const query = boneQuery.trim().toLowerCase();
    const pinnedBones = new Map<number, string>();
    pinnedBones.set(dna.primaryEntity.rootBone, '本体根骨');
    for (const comp of dna.companions) {
      pinnedBones.set(comp.subtreeRootBone, `副主体 · ${COMPANION_KIND_TEXT[comp.kind]}`);
      for (const inst of comp.instances) {
        if (!pinnedBones.has(inst.rootBone)) {
          pinnedBones.set(inst.rootBone, `实例 · ${comp.label}`);
        }
      }
    }
    for (const wg of dna.weaponGroups) {
      if (!pinnedBones.has(wg.gripBone)) {
        pinnedBones.set(wg.gripBone, `武器握骨 · ${wg.label}`);
      }
    }

    if (!doc || doc.bones.length === 0) {
      const fallback: DetectedSubtreeCandidate[] = [];
      for (const [bIdx, badge] of pinnedBones.entries()) {
        const bName = bIdx === dna.primaryEntity.rootBone
          ? dna.primaryEntity.rootBoneName
          : dna.companions.find((c) => c.subtreeRootBone === bIdx)?.subtreeRootBoneName
            ?? dna.companions.flatMap((c) => c.instances).find((i) => i.rootBone === bIdx)?.rootBoneName
            ?? dna.weaponGroups.find((w) => w.gripBone === bIdx)?.gripBoneName
            ?? `bone_${bIdx}`;
        const boneKey = bName || String(bIdx);
        if (query && !bName.toLowerCase().includes(query) && !String(bIdx).includes(query)) continue;
        fallback.push({
          boneIndex: bIdx,
          boneName: bName,
          boneKey,
          depth: 1,
          slotCount: 0,
          sampleRegions: [],
          currentOwnerBadge: badge,
        });
      }
      return fallback;
    }

    const childrenOf: number[][] = Array.from({ length: doc.bones.length }, () => []);
    const depthOf = new Int32Array(doc.bones.length);
    for (let i = 1; i < doc.bones.length; i += 1) {
      const p = doc.bones[i].parent;
      if (p >= 0 && p < doc.bones.length) {
        childrenOf[p].push(i);
        depthOf[i] = depthOf[p] + 1;
      }
    }

    const directSlotsByBone: number[][] = Array.from({ length: doc.bones.length }, () => []);
    doc.slots.forEach((slot, sIdx) => {
      if (slot.bone >= 0 && slot.bone < doc.bones.length) {
        directSlotsByBone[slot.bone].push(sIdx);
      }
    });

    const regionsBySlot = new Map<number, Set<string>>();
    for (const skin of doc.skins) {
      for (const sg of skin.slots) {
        let set = regionsBySlot.get(sg.slot);
        if (!set) {
          set = new Set<string>();
          regionsBySlot.set(sg.slot, set);
        }
        for (const entry of sg.entries) {
          const att = entry.attachment;
          const pathIdx = 'path' in att && typeof att.path === 'number' ? att.path : 0;
          const rName = refString(doc, pathIdx)
            ?? refString(doc, att.name)
            ?? refString(doc, entry.key);
          if (rName) set.add(rName);
        }
      }
    }

    const collectSubtreeSlots = (rootIdx: number): number[] => {
      const stack = [rootIdx];
      const slots: number[] = [];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        slots.push(...directSlotsByBone[cur]);
        for (const child of childrenOf[cur]) stack.push(child);
      }
      return slots;
    };

    const overriddenKeys = new Set(Object.keys(extOverrides?.boneSubtreeOverrides ?? {}));
    const list: DetectedSubtreeCandidate[] = [];

    for (let bIdx = 1; bIdx < doc.bones.length; bIdx += 1) {
      const bName = doc.bones[bIdx]?.name || `bone_${bIdx}`;
      const isPinned = pinnedBones.has(bIdx);
      const isOverridden = overriddenKeys.has(bName) || overriddenKeys.has(String(bIdx)) || overriddenKeys.has(`${bIdx}:${bName}`);
      const depth = depthOf[bIdx];
      if (!query && !isPinned && !isOverridden && depth > 2) continue;

      const subSlots = collectSubtreeSlots(bIdx);
      if (!isPinned && !isOverridden && subSlots.length === 0) continue;

      const regSet = new Set<string>();
      for (const s of subSlots) {
        for (const r of regionsBySlot.get(s) ?? []) regSet.add(r);
      }
      const allRegs = [...regSet];
      if (query) {
        const matchesName = bName.toLowerCase().includes(query) || String(bIdx) === query;
        const matchesReg = allRegs.some((r) => r.toLowerCase().includes(query));
        if (!matchesName && !matchesReg) continue;
      }

      let ownerBadge = pinnedBones.get(bIdx) ?? '';
      if (!ownerBadge) {
        const counts: Record<string, number> = {};
        for (const r of allRegs) {
          const info = regionOwnerLookup.get(r);
          if (info) counts[info.badge] = (counts[info.badge] ?? 0) + 1;
        }
        const dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
        ownerBadge = dominant ? dominant[0] : '未分类子树';
      }

      list.push({
        boneIndex: bIdx,
        boneName: bName,
        boneKey: bName,
        depth,
        slotCount: subSlots.length,
        sampleRegions: allRegs.slice(0, 4),
        currentOwnerBadge: ownerBadge,
      });
    }

    return list.slice(0, query ? 60 : 32);
  }, [doc, dna, boneQuery, extOverrides?.boneSubtreeOverrides, regionOwnerLookup]);

  const allSortedRegions = useMemo(() => {
    const set = new Set<string>(allRegionNames ?? []);
    for (const r of dna.primaryEntity.regions) set.add(r);
    for (const c of dna.companions) for (const r of c.regions) set.add(r);
    for (const wg of dna.weaponGroups) for (const u of wg.units) set.add(u.regionName);
    for (const r of dna.effectRegions) set.add(r);
    for (const r of Object.keys(vis.byRegion)) set.add(r);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [allRegionNames, dna, vis.byRegion]);

  const filteredRegions = useMemo(() => {
    const q = regionQuery.trim().toLowerCase();
    const regOverrides = extOverrides?.regionOwnerOverrides ?? {};
    return allSortedRegions.filter((rName) => {
      if (q && !rName.toLowerCase().includes(q)) return false;
      if (regionFilter === 'all') return true;
      if (regionFilter === 'overridden') return Boolean(regOverrides[rName]);
      const info = regionOwnerLookup.get(rName);
      return info?.kind === regionFilter;
    });
  }, [allSortedRegions, regionQuery, regionFilter, extOverrides?.regionOwnerOverrides, regionOwnerLookup]);

  const visibleRegions = showAllRegions ? filteredRegions : filteredRegions.slice(0, 36);

  function updateOverrides(mutator: (draft: TemplateDnaUserOverrides) => void) {
    const cur: TemplateDnaUserOverrides = structuredClone(overrides ?? {});
    mutator(cur);
    onChangeOverrides(pruneEmptyOverrides(cur));
  }

  function setPrimaryPosture(posture: PrimaryPostureKind) {
    updateOverrides((cur) => {
      cur.primaryPosture = posture;
    });
  }

  function setPrimaryRefSample(animation: string, seconds: number, mode?: AnimationSamplingMode) {
    const curMode = mode
      ?? overrides?.primaryReferenceSample?.samplingMode
      ?? primaryRef.sampleTime.samplingMode
      ?? 'continuous';
    updateOverrides((cur) => {
      cur.primaryReferenceSample = makeReferenceSample(animation, seconds, curMode);
    });
  }

  function clearPrimaryRefSample() {
    updateOverrides((cur) => {
      delete cur.primaryReferenceSample;
    });
  }

  function setCompanionPolicy(assetId: string, policy: ReskinCompanionPolicy) {
    updateOverrides((cur) => {
      cur.companionOverrides ??= {};
      cur.companionOverrides[assetId] = {
        ...(cur.companionOverrides[assetId] ?? {}),
        defaultPolicy: policy,
      };
    });
  }

  function setCompanionKind(assetId: string, kind: CompanionKind) {
    updateOverrides((cur) => {
      cur.companionOverrides ??= {};
      cur.companionOverrides[assetId] = {
        ...(cur.companionOverrides[assetId] ?? {}),
        kind,
      };
    });
  }

  function setCompanionRefSample(
    assetId: string,
    animation: string,
    seconds: number,
    mode: AnimationSamplingMode = 'continuous',
  ) {
    updateOverrides((cur) => {
      cur.companionOverrides ??= {};
      cur.companionOverrides[assetId] = {
        ...(cur.companionOverrides[assetId] ?? {}),
        referenceSample: makeReferenceSample(animation, seconds, mode),
      };
    });
  }

  function clearCompanionRefSample(assetId: string) {
    updateOverrides((cur) => {
      const entry = cur.companionOverrides?.[assetId];
      if (!entry) return;
      delete entry.referenceSample;
      if (Object.keys(entry).length === 0) delete cur.companionOverrides![assetId];
    });
  }

  function setWeaponUnitStrategy(groupId: string, regionName: string, strategy: WeaponUnitStrategy) {
    updateOverrides((cur) => {
      cur.weaponGroupOverrides ??= {};
      const groupOv = cur.weaponGroupOverrides[groupId] ?? {};
      const unitStrategies = { ...(groupOv.unitStrategies ?? {}), [regionName]: strategy };
      cur.weaponGroupOverrides[groupId] = { ...groupOv, unitStrategies };
    });
  }

  function toggleSharedLrSplit(regionName: string, splitEnabled: boolean) {
    updateOverrides((cur) => {
      cur.sharedLrSplits = { ...(cur.sharedLrSplits ?? {}), [regionName]: splitEnabled };
    });
  }

  function getBoneOverrideEntry(cand: DetectedSubtreeCandidate): DnaOwnerOverrideEntry | undefined {
    const map = extOverrides?.boneSubtreeOverrides;
    if (!map) return undefined;
    return map[cand.boneKey] ?? map[String(cand.boneIndex)] ?? map[`${cand.boneIndex}:${cand.boneName}`];
  }

  function setBoneSubtreeOwner(cand: DetectedSubtreeCandidate, val: OwnerSelectValue) {
    const decoded = decodeOwnerSelectValue(val);
    updateOverrides((cur) => {
      const map = { ...(cur.boneSubtreeOverrides ?? {}) };
      delete map[cand.boneKey];
      delete map[String(cand.boneIndex)];
      delete map[`${cand.boneIndex}:${cand.boneName}`];
      if (decoded) {
        map[cand.boneKey] = decoded;
      }
      if (Object.keys(map).length > 0) cur.boneSubtreeOverrides = map;
      else delete cur.boneSubtreeOverrides;
    });
  }

  function setRegionOwner(regionName: string, val: OwnerSelectValue) {
    const decoded = decodeOwnerSelectValue(val);
    updateOverrides((cur) => {
      const map = { ...(cur.regionOwnerOverrides ?? {}) };
      if (decoded) map[regionName] = decoded;
      else delete map[regionName];
      if (Object.keys(map).length > 0) cur.regionOwnerOverrides = map;
      else delete cur.regionOwnerOverrides;
    });
  }

  const primaryOverrideSample = overrides?.primaryReferenceSample;
  const activePrimaryAnim = primaryOverrideSample?.animation ?? primaryRef.sampleTime.animation;
  const activePrimarySec = readSampleSeconds(primaryOverrideSample, primaryRef.sampleTime.effectiveTimeSeconds);
  const activePrimaryMode: AnimationSamplingMode = primaryOverrideSample?.samplingMode ?? primaryRef.sampleTime.samplingMode;
  const boneOverrideCount = Object.keys(extOverrides?.boneSubtreeOverrides ?? {}).length;
  const regionOverrideCount = Object.keys(extOverrides?.regionOwnerOverrides ?? {}).length;

  return (
    <section className="rs-dna-panel" data-reskin-template-dna-panel={dna.templateId} aria-label="Template DNA 基因档案">
      <header className="rs-dna-head">
        <div className="rs-dna-title">
          <Dna size={15} className="rs-dna-icon" aria-hidden="true" />
          <strong>Template DNA 基因档案</strong>
          <span className="rs-dna-rev-badge">v{dna.schemaVersion} · rev.{dna.algorithmRevision}</span>
          {hasOverrides && <span className="rs-dna-override-badge">含人工覆写</span>}
        </div>
        <div className="rs-dna-head-actions">
          {hasOverrides && (
            <button
              type="button"
              className="rs-quiet"
              disabled={disabled}
              onClick={() => onChangeOverrides(undefined)}
              title="清除全部手动 DNA 覆写，恢复客观拓扑推断结果"
            >
              <RotateCcw size={12} />恢复自动推断
            </button>
          )}
          <button
            type="button"
            className="rs-quiet"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? <><ChevronUp size={13} />收起档案</> : <><ChevronDown size={13} />展开档案</>}
          </button>
        </div>
      </header>

      {/* Compact summary strip always visible */}
      <div className="rs-dna-summary-strip">
        <span>主姿态：<b>{POSTURE_TEXT[dna.primaryEntity.posture]}</b></span>
        <span>副主体：<b>{dna.companions.length}</b> 套</span>
        <span>武器组：<b>{dna.weaponGroups.length}</b> 组</span>
        <span>左右共图：<b>{dna.sharedLrPairs.length}</b> 对</span>
        <span>可见/遮挡/死片：<b>{activeVisibleCount} / {occludedCount + transparentCount} / {deadCount}</b></span>
      </div>

      {expanded && (
        <div className="rs-dna-body">
          {/* 1. Primary Posture & Temporal Activation + Reference Sample Override */}
          <div className="rs-dna-block">
            <div className="rs-dna-block-head">
              <span><Layers size={13} />主实体姿态与时序参考帧</span>
              <code>
                {PRESENCE_TEXT[dna.primaryEntity.activation.presenceMode]} · {primaryRef.sampleTime.animation}@{primaryRef.sampleTime.effectiveTimeSeconds.toFixed(2)}s
                （透射可见 {Math.round(primaryRef.foregroundVisibility * 100)}%）
              </code>
            </div>
            <div className="rs-dna-row">
              <span className="rs-dna-muted">
                根骨 <code>{dna.primaryEntity.rootBoneName}</code> · 主角部件 {dna.primaryEntity.regions.length} 张
              </span>
              <label className="rs-dna-inline-select">
                <span>主姿态判定</span>
                <select
                  aria-label="主实体姿态覆写"
                  value={dna.primaryEntity.posture}
                  disabled={disabled}
                  onChange={(e) => setPrimaryPosture(e.target.value as PrimaryPostureKind)}
                >
                  {(Object.keys(POSTURE_TEXT) as PrimaryPostureKind[]).map((key) => (
                    <option key={key} value={key}>{POSTURE_TEXT[key]}</option>
                  ))}
                </select>
              </label>
            </div>
            {animationOptions.length > 0 && (
              <div className="rs-dna-row" data-dna-primary-ref>
                <span className="rs-dna-muted">
                  <Clock size={12} aria-hidden="true" /> 主体取景参考帧覆写
                </span>
                <div className="rs-dna-head-actions">
                  <label className="rs-dna-inline-select">
                    <span>动作</span>
                    <select
                      aria-label="主实体参考动作覆写"
                      value={activePrimaryAnim}
                      disabled={disabled}
                      onChange={(e) => setPrimaryRefSample(e.target.value, 0, activePrimaryMode)}
                    >
                      {animationOptions.map((opt) => (
                        <option key={opt.name} value={opt.name}>{opt.name}</option>
                      ))}
                    </select>
                  </label>
                  <label className="rs-dna-inline-select">
                    <span>时间(s)</span>
                    <input
                      type="number"
                      min={0}
                      max={durationOfAnim(activePrimaryAnim)}
                      step={0.01}
                      className="rs-strategy-budget-input"
                      aria-label="主实体参考时间秒数"
                      disabled={disabled || activePrimaryMode === 'setup_pose'}
                      value={Number(activePrimarySec.toFixed(3))}
                      onChange={(e) => {
                        const parsed = Number(e.target.value);
                        setPrimaryRefSample(activePrimaryAnim, Number.isFinite(parsed) && parsed >= 0 ? parsed : 0, activePrimaryMode);
                      }}
                    />
                  </label>
                  <label className="rs-dna-inline-select">
                    <select
                      aria-label="主实体采样模式"
                      value={activePrimaryMode}
                      disabled={disabled}
                      onChange={(e) => setPrimaryRefSample(activePrimaryAnim, activePrimarySec, e.target.value as AnimationSamplingMode)}
                    >
                      {(Object.keys(SAMPLING_MODE_TEXT) as AnimationSamplingMode[]).map((m) => (
                        <option key={m} value={m}>{SAMPLING_MODE_TEXT[m]}</option>
                      ))}
                    </select>
                  </label>
                  {Boolean(primaryOverrideSample) && (
                    <button
                      type="button"
                      className="rs-quiet"
                      disabled={disabled}
                      onClick={clearPrimaryRefSample}
                      title="恢复自动最优参考帧"
                    >
                      <RotateCcw size={11} />自动帧
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 2. 5-Tier Visibility Funnel */}
          <div className="rs-dna-block">
            <div className="rs-dna-block-head">
              <span><Eye size={13} />五级可见性漏斗与保守保留统计（共 {vis.totalRegions} 张切片）</span>
            </div>
            <div className="rs-dna-vis-pills">
              <span className="rs-dna-pill rs-dna-pill-ok" title={vis.visibleResidentRegions.join(', ')}>
                常驻显露 {vis.visibleResidentRegions.length}
              </span>
              <span className="rs-dna-pill rs-dna-pill-info" title={vis.visibleIntermittentRegions.join(', ')}>
                动作切换显露 {vis.visibleIntermittentRegions.length}
              </span>
              <span className="rs-dna-pill rs-dna-pill-warn" title={vis.sampledOccludedRegions.join(', ')}>
                前景遮挡保留 {occludedCount}
              </span>
              <span className="rs-dna-pill rs-dna-pill-warn" title={vis.sampledTransparentRegions.join(', ')}>
                透明保护不删 {transparentCount}
              </span>
              <span className="rs-dna-pill rs-dna-pill-muted" title={vis.staticUnmountedRegions.join(', ')}>
                静态未挂载跳过 {vis.staticUnmountedRegions.length}
              </span>
              <span className="rs-dna-pill rs-dna-pill-muted" title={vis.staticUnreferencedRegions.join(', ')}>
                零引用废片跳过 {vis.staticUnreferencedRegions.length}
              </span>
            </div>
          </div>

          {/* 3. Companion Assets, Kind/Policy & Reference Sample Overrides */}
          <div className="rs-dna-block">
            <div className="rs-dna-block-head">
              <span>副主体资源与骨骼实例（{dna.companions.length}）</span>
            </div>
            {dna.companions.length === 0 ? (
              <small className="rs-dna-empty">当前模板无独立副主体或召唤坐骑（可在下方「子树与部件归属覆写」手动拆出副主体轨道）</small>
            ) : (
              <div className="rs-dna-list">
                {dna.companions.map((comp) => {
                  const ref = comp.activation.referenceFrame;
                  const instanceNames = comp.instances.map((inst) => inst.rootBoneName).join('、');
                  const compOv = overrides?.companionOverrides?.[comp.assetId];
                  const compRefOv = compOv?.referenceSample;
                  const compAnim = compRefOv?.animation ?? ref.sampleTime.animation;
                  const compSec = readSampleSeconds(compRefOv, ref.sampleTime.effectiveTimeSeconds);
                  const compMode: AnimationSamplingMode = compRefOv?.samplingMode ?? ref.sampleTime.samplingMode;

                  return (
                    <div key={comp.assetId} className="rs-dna-item rs-dna-weapon-group" data-dna-companion={comp.assetId}>
                      <div className="rs-dna-row">
                        <div className="rs-dna-item-main">
                          <div className="rs-dna-item-title">
                            <span className="rs-dna-badge rs-dna-badge-accent">{COMPANION_KIND_TEXT[comp.kind]}</span>
                            <strong>{comp.label}</strong>
                            <span className="rs-dna-badge" title={`实例根骨：${instanceNames}`}>
                              {comp.instances.length} 个骨骼实例
                            </span>
                            <span className="rs-dna-muted">
                              有效 {comp.activeRegions.length} 张
                              {comp.unmountedRegions.length > 0 ? ` · 死件跳过 ${comp.unmountedRegions.length} 张` : ''}
                              {comp.completionCandidateRegions.length > 0 ? ` · 补全候选 ${comp.completionCandidateRegions.length} 张` : ''}
                            </span>
                          </div>
                          <small className="rs-dna-sub">
                            {PRESENCE_TEXT[comp.activation.presenceMode]} · 最优取景帧{' '}
                            <code>{ref.sampleTime.animation}@{ref.sampleTime.effectiveTimeSeconds.toFixed(2)}s</code>
                            （可见率 {Math.round(ref.foregroundVisibility * 100)}%）
                            {comp.instances.length > 1 ? ` · 实例根骨：${instanceNames}` : ''}
                            {comp.activation.supplementaryRevealFrames.length > 0
                              ? ` · 补充显露帧 ${comp.activation.supplementaryRevealFrames.length} 处`
                              : ''}
                          </small>
                        </div>
                        <div className="rs-dna-head-actions">
                          <label className="rs-dna-inline-select">
                            <span>类型</span>
                            <select
                              aria-label={`${comp.label} 副主体类型`}
                              value={comp.kind}
                              disabled={disabled}
                              onChange={(e) => setCompanionKind(comp.assetId, e.target.value as CompanionKind)}
                            >
                              {(Object.keys(COMPANION_KIND_TEXT) as CompanionKind[]).map((k) => (
                                <option key={k} value={k}>{COMPANION_KIND_TEXT[k]}</option>
                              ))}
                            </select>
                          </label>
                          <label className="rs-dna-inline-select">
                            <span>默认策略</span>
                            <select
                              aria-label={`${comp.label} 默认处理策略`}
                              value={comp.defaultPolicy}
                              disabled={disabled}
                              onChange={(e) => setCompanionPolicy(comp.assetId, e.target.value as ReskinCompanionPolicy)}
                            >
                              {(Object.keys(COMPANION_POLICY_TEXT) as ReskinCompanionPolicy[]).map((pol) => (
                                <option key={pol} value={pol}>{COMPANION_POLICY_TEXT[pol]}</option>
                              ))}
                            </select>
                          </label>
                        </div>
                      </div>

                      {animationOptions.length > 0 && (
                        <div className="rs-dna-row" data-dna-companion-ref={comp.assetId}>
                          <span className="rs-dna-muted">参考动作与时间覆写</span>
                          <div className="rs-dna-head-actions">
                            <label className="rs-dna-inline-select">
                              <span>动作</span>
                              <select
                                aria-label={`${comp.label} 参考动作覆写`}
                                value={compAnim}
                                disabled={disabled}
                                onChange={(e) => setCompanionRefSample(comp.assetId, e.target.value, 0, compMode)}
                              >
                                {animationOptions.map((opt) => (
                                  <option key={opt.name} value={opt.name}>{opt.name}</option>
                                ))}
                              </select>
                            </label>
                            <label className="rs-dna-inline-select">
                              <span>时间(s)</span>
                              <input
                                type="number"
                                min={0}
                                max={durationOfAnim(compAnim)}
                                step={0.01}
                                className="rs-strategy-budget-input"
                                aria-label={`${comp.label} 参考时间秒数`}
                                disabled={disabled || compMode === 'setup_pose'}
                                value={Number(compSec.toFixed(3))}
                                onChange={(e) => {
                                  const parsed = Number(e.target.value);
                                  setCompanionRefSample(comp.assetId, compAnim, Number.isFinite(parsed) && parsed >= 0 ? parsed : 0, compMode);
                                }}
                              />
                            </label>
                            <label className="rs-dna-inline-select">
                              <select
                                aria-label={`${comp.label} 采样模式`}
                                value={compMode}
                                disabled={disabled}
                                onChange={(e) => setCompanionRefSample(comp.assetId, compAnim, compSec, e.target.value as AnimationSamplingMode)}
                              >
                                {(Object.keys(SAMPLING_MODE_TEXT) as AnimationSamplingMode[]).map((m) => (
                                  <option key={m} value={m}>{SAMPLING_MODE_TEXT[m]}</option>
                                ))}
                              </select>
                            </label>
                            {Boolean(compRefOv) && (
                              <button
                                type="button"
                                className="rs-quiet"
                                disabled={disabled}
                                onClick={() => clearCompanionRefSample(comp.assetId)}
                                title="恢复该副主体自动最优参考帧"
                              >
                                <RotateCcw size={11} />自动帧
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 4. Weapon Groups, Relation Badges & 4-Gate Rigidity Status */}
          <div className="rs-dna-block">
            <div className="rs-dna-block-head">
              <span>武器组耦合关系与刚性四门禁（{dna.weaponGroups.length}）</span>
            </div>
            {dna.weaponGroups.length === 0 ? (
              <small className="rs-dna-empty">当前模板无活跃挂载武器</small>
            ) : (
              <div className="rs-dna-list">
                {dna.weaponGroups.map((wg) => {
                  const ref = wg.activation.referenceFrame;
                  const groupLockedNonRigid = wg.enforceSharedGeometry
                    && wg.units.some((u) => !u.isRepeatingChainLink && !u.gateMetrics.passesAllGates);
                  const constraintTags = [
                    wg.constraints.hasStateSwap ? '状态切换' : '',
                    wg.constraints.hasSharedTexture ? '共用贴图' : '',
                    wg.constraints.hasPivotCoupling ? '枢轴咬合' : '',
                    wg.constraints.hasSlotTransfer ? '跨槽换手/脱手' : '',
                  ].filter(Boolean);

                  return (
                    <div key={wg.groupId} className="rs-dna-item rs-dna-weapon-group" data-dna-weapon-group={wg.groupId}>
                      <div className="rs-dna-item-title">
                        <strong>{wg.label}</strong>
                        <span className="rs-dna-badge rs-dna-badge-accent">{RELATION_TEXT[wg.relation]}</span>
                        <span className="rs-dna-badge">
                          {wg.enforceSharedGeometry ? '整组共享几何约束' : '单元独立混合策略'}
                        </span>
                        {constraintTags.map((tag) => (
                          <span key={tag} className="rs-dna-tag">{tag}</span>
                        ))}
                        <code className="rs-dna-code-right">
                          {ref.sampleTime.animation}@{ref.sampleTime.effectiveTimeSeconds.toFixed(2)}s
                        </code>
                      </div>
                      <div className="rs-dna-unit-list">
                        {wg.units.map((unit) => {
                          const gm = unit.gateMetrics;
                          const canRigid = !unit.isRepeatingChainLink && gm.passesAllGates && !groupLockedNonRigid;
                          return (
                            <div key={unit.unitId} className="rs-dna-unit-row">
                              <div className="rs-dna-unit-info">
                                <code>{unit.regionName}</code>
                                {unit.isRepeatingChainLink ? (
                                  <span className="rs-dna-gate rs-dna-gate-info">重复链环小图</span>
                                ) : gm.passesAllGates ? (
                                  <span
                                    className="rs-dna-gate rs-dna-gate-ok"
                                    title={`单骨满控占比 ${(gm.minFullControlBoneShare * 100).toFixed(0)}% · 最大 deform ${gm.maxDeformOffset.toFixed(2)} · 跨动作残差 ${gm.maxWorldResidual.toFixed(2)}`}
                                  >
                                    <ShieldCheck size={12} />四门禁通过
                                  </span>
                                ) : (
                                  <span
                                    className="rs-dna-gate rs-dna-gate-protect"
                                    title={`单骨满控占比 ${(gm.minFullControlBoneShare * 100).toFixed(0)}% · 最大 deform ${gm.maxDeformOffset.toFixed(2)} · 跨动作残差 ${gm.maxWorldResidual.toFixed(2)}${gm.worstAnimation ? ` (@${gm.worstAnimation})` : ''}`}
                                  >
                                    <ShieldAlert size={12} />
                                    四门禁保护（{GATE_FAILURE_TEXT[gm.failureReason ?? ''] ?? '非刚性网格'}）
                                  </span>
                                )}
                              </div>
                              <select
                                aria-label={`武器单元 ${unit.regionName} 换皮策略`}
                                className="rs-dna-strategy-select"
                                value={unit.strategy}
                                disabled={disabled}
                                onChange={(e) => setWeaponUnitStrategy(wg.groupId, unit.regionName, e.target.value as WeaponUnitStrategy)}
                              >
                                {(Object.keys(STRATEGY_TEXT) as WeaponUnitStrategy[]).map((st) => (
                                  <option
                                    key={st}
                                    value={st}
                                    disabled={st === 'rigid_free_reshape' && !canRigid}
                                  >
                                    {STRATEGY_TEXT[st]}{st === 'rigid_free_reshape' && !canRigid ? '（门禁拦截不可选）' : ''}
                                  </option>
                                ))}
                              </select>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 5. Shared L/R Texture Pairs (`LRshare`) & User Split Toggles */}
          <div className="rs-dna-block">
            <div className="rs-dna-block-head">
              <span><Split size={13} />左右共用贴图约束与虚拟拆槽（LRshare · {dna.sharedLrPairs.length}）</span>
            </div>
            {dna.sharedLrPairs.length === 0 ? (
              <small className="rs-dna-empty">未检测到左右双侧混用的主角单贴图槽位</small>
            ) : (
              <div className="rs-dna-lr-list">
                {dna.sharedLrPairs.map((pair) => (
                  <label key={pair.regionName} className="rs-dna-lr-item" data-dna-lr-pair={pair.regionName}>
                    <div className="rs-dna-lr-meta">
                      <code>{pair.regionName}</code>
                      <span className="rs-dna-tag">{pair.label}</span>
                      <small>
                        左槽 {pair.leftSlotNames.join('/')} ⟷ 右槽 {pair.rightSlotNames.join('/')}
                      </small>
                    </div>
                    <span className="rs-dna-lr-toggle">
                      <input
                        type="checkbox"
                        checked={pair.splitByDefault}
                        disabled={disabled}
                        onChange={(e) => toggleSharedLrSplit(pair.regionName, e.target.checked)}
                      />
                      <span>{pair.splitByDefault ? '自动拆分为 _L / _R 独立贴图' : '强制对称复用同一贴图'}</span>
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>

          {/* 6. Subtree & Region Ownership Override Editor */}
          <div className="rs-dna-block" data-dna-ownership-editor>
            <div className="rs-dna-block-head">
              <span>
                <GitBranch size={13} />
                子树与部件归属覆写（本体 / 副主体 / 武器 / 特效）
              </span>
              {(boneOverrideCount > 0 || regionOverrideCount > 0) && (
                <code>已覆写：子树 {boneOverrideCount} 处 · 部件 {regionOverrideCount} 张</code>
              )}
            </div>

            <div className="rs-dna-row">
              <div className="rs-segment" role="tablist" aria-label="归属覆写粒度切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={ownershipTab === 'subtree'}
                  aria-pressed={ownershipTab === 'subtree'}
                  onClick={() => setOwnershipTab('subtree')}
                >
                  骨骼子树归属{boneOverrideCount > 0 ? ` (${boneOverrideCount})` : ''}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={ownershipTab === 'region'}
                  aria-pressed={ownershipTab === 'region'}
                  onClick={() => setOwnershipTab('region')}
                >
                  单部件归属{regionOverrideCount > 0 ? ` (${regionOverrideCount})` : ''}
                </button>
              </div>
              <span className="rs-dna-muted">
                {ownershipTab === 'subtree'
                  ? '整棵骨骼子树及其下属槽位统一改判归属轨道'
                  : '针对单张贴图部件微调归属轨道'}
              </span>
            </div>

            {ownershipTab === 'subtree' ? (
              <div className="rs-dna-list" data-dna-subtree-editor>
                <div className="rs-dna-row">
                  <input
                    type="search"
                    className="rs-part-label-input"
                    aria-label="搜索骨骼子树或包含部件"
                    placeholder="按骨骼名或部件名筛选子树（如 bone195、niao、kl_）…"
                    value={boneQuery}
                    onChange={(e) => setBoneQuery(e.target.value)}
                  />
                </div>
                {subtreeCandidates.length === 0 ? (
                  <small className="rs-dna-empty">未找到匹配的骨骼子树</small>
                ) : (
                  <div className="rs-dna-unit-list">
                    {subtreeCandidates.map((cand) => {
                      const activeEntry = getBoneOverrideEntry(cand);
                      const selectVal = encodeOwnerSelectValue(activeEntry);
                      return (
                        <div key={`${cand.boneIndex}:${cand.boneName}`} className="rs-dna-unit-row" data-dna-subtree-row={cand.boneKey}>
                          <div className="rs-dna-unit-info">
                            <code>#{cand.boneIndex} {cand.boneName}</code>
                            <span className={activeEntry ? 'rs-dna-badge rs-dna-badge-accent' : 'rs-dna-badge'}>
                              {cand.currentOwnerBadge}
                            </span>
                            {cand.slotCount > 0 && (
                              <span className="rs-dna-muted">
                                {cand.slotCount} 槽位
                                {cand.sampleRegions.length > 0 ? `（${cand.sampleRegions.join('、')}）` : ''}
                              </span>
                            )}
                          </div>
                          <select
                            aria-label={`骨骼子树 ${cand.boneName} 归属覆写`}
                            data-dna-bone-override={cand.boneKey}
                            className="rs-dna-strategy-select"
                            value={selectVal}
                            disabled={disabled}
                            onChange={(e) => setBoneSubtreeOwner(cand, e.target.value as OwnerSelectValue)}
                          >
                            {OWNER_SELECT_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>{opt.label}</option>
                            ))}
                          </select>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div className="rs-dna-list" data-dna-region-editor>
                <div className="rs-dna-row">
                  <input
                    type="search"
                    className="rs-part-label-input"
                    aria-label="搜索部件贴图名称"
                    placeholder="按部件名称筛选（如 yidai、kl_fa6、bihou、wuqi）…"
                    value={regionQuery}
                    onChange={(e) => setRegionQuery(e.target.value)}
                  />
                  <label className="rs-dna-inline-select">
                    <span>筛选</span>
                    <select
                      aria-label="部件当前归属筛选"
                      value={regionFilter}
                      onChange={(e) => setRegionFilter(e.target.value as RegionFilterTab)}
                    >
                      <option value="all">全部部件 ({allSortedRegions.length})</option>
                      <option value="overridden">仅已覆写 ({regionOverrideCount})</option>
                      <option value="primary">本体角色 ({dna.primaryEntity.regions.length})</option>
                      <option value="companion">副主体 ({dna.companions.reduce((s, c) => s + c.regions.length, 0)})</option>
                      <option value="weapon">武器 ({dna.weaponGroups.reduce((s, g) => s + g.units.length, 0)})</option>
                      <option value="effect">特效 ({dna.effectRegions.length})</option>
                    </select>
                  </label>
                </div>
                {visibleRegions.length === 0 ? (
                  <small className="rs-dna-empty">当前筛选条件下无匹配部件</small>
                ) : (
                  <>
                    <div className="rs-dna-unit-list">
                      {visibleRegions.map((rName) => {
                        const activeEntry = extOverrides?.regionOwnerOverrides?.[rName];
                        const selectVal = encodeOwnerSelectValue(activeEntry);
                        const ownerInfo = regionOwnerLookup.get(rName);
                        return (
                          <div key={rName} className="rs-dna-unit-row" data-dna-region-row={rName}>
                            <div className="rs-dna-unit-info">
                              <code>{rName}</code>
                              <span className={activeEntry ? 'rs-dna-badge rs-dna-badge-accent' : 'rs-dna-badge'}>
                                {ownerInfo?.badge ?? '其他'}
                              </span>
                            </div>
                            <select
                              aria-label={`部件 ${rName} 归属覆写`}
                              data-dna-region-override={rName}
                              className="rs-dna-strategy-select"
                              value={selectVal}
                              disabled={disabled}
                              onChange={(e) => setRegionOwner(rName, e.target.value as OwnerSelectValue)}
                            >
                              {OWNER_SELECT_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                    {filteredRegions.length > 36 && (
                      <div className="rs-dna-row">
                        <small className="rs-dna-muted">
                          当前显示 {visibleRegions.length} / {filteredRegions.length} 张部件
                        </small>
                        <button
                          type="button"
                          className="rs-quiet"
                          onClick={() => setShowAllRegions((v) => !v)}
                        >
                          {showAllRegions ? '收起列表' : `展开全部 ${filteredRegions.length} 张`}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
