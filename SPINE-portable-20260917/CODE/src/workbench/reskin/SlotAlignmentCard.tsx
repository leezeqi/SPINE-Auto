import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Eye, EyeOff, Plus, RotateCcw, Scissors, Sparkles, Trash2 } from 'lucide-react';
import {
  canTrimAlignmentSlot,
  SLOT_TRIM_MAX_RATIO,
  SLOT_TRIM_MIN_RATIO,
  type SlotAbsorptionRule,
  type SlotAlignmentDirection,
  type SlotAlignmentExpandTier,
  type SlotAlignmentPlan,
  type SlotTrimRule,
  type TemplateAlignmentSlotDescriptor,
} from '../../modules/reskin/core/slotAlignment.ts';
import {
  listVlmModelChoices,
  readPreferredVlmModelId,
  writePreferredVlmModelId,
  type VlmModelChoice,
} from '../../modules/reskin/vlmClient';
import { VlmModelSourceSelect } from './ModelSourceSelect';

type DirectionPresetKey = 'all' | 'top' | 'bottom' | 'left' | 'right' | 'top-left' | 'top-right';
type TrimPresetKey = 'bottom' | 'top' | 'left' | 'right' | 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';

const TRIM_PRESETS: Array<{ key: TrimPresetKey; label: string; edges: SlotAlignmentDirection[] }> = [
  { key: 'bottom', label: '底部裁切（收短垂袖/长摆）', edges: ['bottom'] },
  { key: 'top', label: '顶部裁切', edges: ['top'] },
  { key: 'left', label: '左侧裁切', edges: ['left'] },
  { key: 'right', label: '右侧裁切', edges: ['right'] },
  { key: 'bottom-left', label: '底 + 左裁切', edges: ['bottom', 'left'] },
  { key: 'bottom-right', label: '底 + 右裁切', edges: ['bottom', 'right'] },
  { key: 'top-left', label: '顶 + 左裁切', edges: ['top', 'left'] },
  { key: 'top-right', label: '顶 + 右裁切', edges: ['top', 'right'] },
];

function trimPresetOfEdges(edges?: readonly SlotAlignmentDirection[]): TrimPresetKey {
  const sorted = [...new Set(edges ?? [])].sort().join('+');
  if (sorted === 'top') return 'top';
  if (sorted === 'left') return 'left';
  if (sorted === 'right') return 'right';
  if (sorted === 'bottom+left') return 'bottom-left';
  if (sorted === 'bottom+right') return 'bottom-right';
  if (sorted === 'left+top') return 'top-left';
  if (sorted === 'right+top') return 'top-right';
  return 'bottom';
}

function trimEdgesOfPreset(key: TrimPresetKey): SlotAlignmentDirection[] {
  return TRIM_PRESETS.find((p) => p.key === key)?.edges ?? ['bottom'];
}

const DIRECTION_PRESETS: Array<{ key: DirectionPresetKey; label: string; dirs: SlotAlignmentDirection[] }> = [
  { key: 'all', label: '四周均匀扩框', dirs: [] },
  { key: 'top', label: '向上扩框（冠/肩顶）', dirs: ['top'] },
  { key: 'bottom', label: '向下扩框（衣摆/坠饰）', dirs: ['bottom'] },
  { key: 'left', label: '向左扩框', dirs: ['left'] },
  { key: 'right', label: '向右扩框', dirs: ['right'] },
  { key: 'top-left', label: '左上扩框（左外肩）', dirs: ['top', 'left'] },
  { key: 'top-right', label: '右上扩框（右外肩）', dirs: ['top', 'right'] },
];

function presetOfDirections(dirs?: readonly SlotAlignmentDirection[]): DirectionPresetKey {
  if (!dirs || dirs.length === 0) return 'all';
  const sorted = [...new Set(dirs)].sort().join('+');
  if (sorted === 'top') return 'top';
  if (sorted === 'bottom') return 'bottom';
  if (sorted === 'left') return 'left';
  if (sorted === 'right') return 'right';
  if (sorted === 'left+top') return 'top-left';
  if (sorted === 'right+top') return 'top-right';
  return 'all';
}

function directionsOfPreset(key: DirectionPresetKey): SlotAlignmentDirection[] {
  return DIRECTION_PRESETS.find((p) => p.key === key)?.dirs ?? [];
}

const TIER_LABELS: Record<SlotAlignmentExpandTier, string> = {
  compact: '紧凑 (+22%)',
  standard: '标准 (+42%)',
  generous: '宽松 (+65%)',
};

const VERDICT_BADGE: Record<SlotAlignmentPlan['verdict'], string> = {
  '1to1': '1:1 刚好一致',
  skin_has_more: '多了 · 合并扩展',
  skin_has_fewer: '少了 · 留空跳过',
  mixed: '增减混合对齐',
};

type SlotAlignmentPatch = Partial<
  Pick<SlotAlignmentPlan, 'omittedRegions' | 'absorptions' | 'trims' | 'regionNotes' | 'userRegionOverrides'>
>;

export function SlotAlignmentCard({
  plan,
  slots,
  disabled = false,
  vlmBusy = false,
  onUpdatePlan,
  onRunVlm,
}: {
  plan: SlotAlignmentPlan | null | undefined;
  slots: readonly TemplateAlignmentSlotDescriptor[] | undefined;
  disabled?: boolean;
  vlmBusy?: boolean;
  onUpdatePlan: (patch: SlotAlignmentPatch) => void;
  onRunVlm: (options?: { modelId?: string; resetUserOverrides?: boolean }) => void;
}) {
  const [vlmChoices, setVlmChoices] = useState<VlmModelChoice[]>([]);
  const [selectedVlmId, setSelectedVlmId] = useState<string>(readPreferredVlmModelId);
  const [expanded, setExpanded] = useState(false);
  const [addingOpen, setAddingOpen] = useState(false);
  const [newFeature, setNewFeature] = useState('');
  const [newHost, setNewHost] = useState('');
  const [newTier, setNewTier] = useState<SlotAlignmentExpandTier>('standard');
  const [newDirPreset, setNewDirPreset] = useState<DirectionPresetKey>('all');
  const [featureDrafts, setFeatureDrafts] = useState<Record<string, string>>({});
  const [addingTrimOpen, setAddingTrimOpen] = useState(false);
  const [newTrimRegion, setNewTrimRegion] = useState('');
  const [newTrimPreset, setNewTrimPreset] = useState<TrimPresetKey>('bottom');
  const [newTrimRatioPct, setNewTrimRatioPct] = useState<number>(45);
  const [newTrimReason, setNewTrimReason] = useState('');
  const [trimRatioDrafts, setTrimRatioDrafts] = useState<Record<string, number>>({});
  const [trimReasonDrafts, setTrimReasonDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    listVlmModelChoices().then((choices) => {
      if (cancelled) return;
      setVlmChoices(choices);
      if (choices.length > 0) {
        setSelectedVlmId((prev) => (prev && choices.some((c) => c.id === prev) ? prev : choices[0].id));
      }
    }, () => undefined);
    return () => { cancelled = true; };
  }, []);

  const descriptorList = useMemo(() => slots ?? [], [slots]);
  const omittedSet = useMemo(() => new Set(plan?.omittedRegions ?? []), [plan?.omittedRegions]);
  const absorptions = useMemo(() => plan?.absorptions ?? [], [plan?.absorptions]);
  const trims = useMemo(() => plan?.trims ?? [], [plan?.trims]);
  const descriptorByRegion = useMemo(
    () => new Map(descriptorList.map((d) => [d.regionName, d])),
    [descriptorList],
  );

  // Group omittable decorative/outer slots by `primaryGroupRegion` so `ALT`/`BK` switch siblings toggle together as 1 clean pill.
  const omittableGroups = useMemo(() => {
    const map = new Map<string, { primary: TemplateAlignmentSlotDescriptor; members: TemplateAlignmentSlotDescriptor[] }>();
    for (const desc of descriptorList) {
      if (!desc.canOmit) continue;
      const key = desc.primaryGroupRegion;
      const existing = map.get(key);
      if (existing) {
        existing.members.push(desc);
        if (desc.regionName === key) existing.primary = desc;
      } else {
        map.set(key, { primary: desc, members: [desc] });
      }
    }
    return [...map.values()];
  }, [descriptorList]);

  const activeHostCandidates = useMemo(
    () => descriptorList.filter((d) => d.lane === 'character' && !omittedSet.has(d.regionName) && d.idleActive),
    [descriptorList, omittedSet],
  );
  const allHostCandidates = useMemo(
    () => (activeHostCandidates.length > 0
      ? activeHostCandidates
      : descriptorList.filter((d) => d.lane === 'character' && !omittedSet.has(d.regionName))),
    [activeHostCandidates, descriptorList, omittedSet],
  );
  const lockedCoreCount = useMemo(
    () => descriptorList.filter((d) => d.lane === 'character' && !d.canOmit).length,
    [descriptorList],
  );
  const trimCandidates = useMemo(
    () => allHostCandidates.filter((d) => canTrimAlignmentSlot(d)),
    [allHostCandidates],
  );
  const availableTrimCandidates = useMemo(() => {
    const used = new Set(trims.map((t) => t.regionName));
    return trimCandidates.filter((d) => !used.has(d.regionName));
  }, [trimCandidates, trims]);

  useEffect(() => {
    if (!newHost && allHostCandidates.length > 0) {
      const torsoOrHead = allHostCandidates.find((d) => d.anatomyRole === 'torso') ?? allHostCandidates[0];
      setNewHost(torsoOrHead.regionName);
    }
  }, [newHost, allHostCandidates]);

  useEffect(() => {
    if ((!newTrimRegion || !availableTrimCandidates.some((d) => d.regionName === newTrimRegion)) && availableTrimCandidates.length > 0) {
      const preferred = availableTrimCandidates.find((d) => /\b(?:SLEEVE|FOREARM|SKIRT|FRONT HEM|FR-HEM)\b/iu.test(d.label))
        ?? availableTrimCandidates[0];
      setNewTrimRegion(preferred.regionName);
    }
  }, [newTrimRegion, availableTrimCandidates]);

  useEffect(() => {
    setFeatureDrafts({});
  }, [plan?.poseIndex, absorptions.length]);

  useEffect(() => {
    setTrimRatioDrafts({});
    setTrimReasonDrafts({});
  }, [plan?.poseIndex, trims]);

  if (!descriptorList.length) return null;

  const verdict = plan?.verdict ?? '1to1';
  const sourceText = plan?.source === 'vlm'
    ? `AI 视觉判定${plan.modelLabel ? ` · ${plan.modelLabel}` : ''}`
    : plan?.source === 'user-edited'
      ? '人工已校准'
      : '本地拓扑预判';

  function toggleOmitGroup(members: readonly TemplateAlignmentSlotDescriptor[], currentlyOmitted: boolean) {
    const nextOmitted = new Set(omittedSet);
    const nextOverrides: Record<string, 'keep' | 'omit'> = { ...(plan?.userRegionOverrides ?? {}) };
    const nextMode: 'keep' | 'omit' = currentlyOmitted ? 'keep' : 'omit';
    for (const m of members) {
      nextOverrides[m.regionName] = nextMode;
      if (nextMode === 'omit') nextOmitted.add(m.regionName);
      else nextOmitted.delete(m.regionName);
    }
    onUpdatePlan({
      omittedRegions: [...nextOmitted],
      absorptions,
      regionNotes: plan?.regionNotes,
      userRegionOverrides: nextOverrides,
    });
  }

  function restoreAllOmitted() {
    const nextOverrides: Record<string, 'keep' | 'omit'> = { ...(plan?.userRegionOverrides ?? {}) };
    for (const rn of omittedSet) nextOverrides[rn] = 'keep';
    onUpdatePlan({
      omittedRegions: [],
      absorptions,
      regionNotes: plan?.regionNotes,
      userRegionOverrides: nextOverrides,
    });
  }

  function updateAbsorption(id: string, patch: Partial<SlotAbsorptionRule>) {
    const nextAbs = absorptions.map((item) => (item.id === id ? { ...item, ...patch } : item));
    onUpdatePlan({
      omittedRegions: [...omittedSet],
      absorptions: nextAbs,
      regionNotes: plan?.regionNotes,
      userRegionOverrides: plan?.userRegionOverrides,
    });
  }

  function removeAbsorption(id: string) {
    onUpdatePlan({
      omittedRegions: [...omittedSet],
      absorptions: absorptions.filter((item) => item.id !== id),
      regionNotes: plan?.regionNotes,
      userRegionOverrides: plan?.userRegionOverrides,
    });
  }

  function confirmAddAbsorption() {
    const cleanFeature = newFeature.trim();
    const targetHost = newHost || allHostCandidates[0]?.regionName;
    if (!cleanFeature || !targetHost) return;
    const dirs = directionsOfPreset(newDirPreset);
    const nextRule: SlotAbsorptionRule = {
      id: `abs-user-${Date.now().toString(36)}`,
      feature: cleanFeature.slice(0, 36),
      hostRegion: targetHost,
      expandTier: newTier,
      ...(dirs.length ? { directions: dirs } : {}),
    };
    setNewFeature('');
    setAddingOpen(false);
    onUpdatePlan({
      omittedRegions: [...omittedSet],
      absorptions: [...absorptions, nextRule],
      regionNotes: plan?.regionNotes,
      userRegionOverrides: plan?.userRegionOverrides,
    });
  }

  function updateTrimRule(regionName: string, patch: Partial<SlotTrimRule>) {
    const nextTrims = trims.map((item) => (item.regionName === regionName ? { ...item, ...patch } : item));
    onUpdatePlan({
      omittedRegions: [...omittedSet],
      absorptions,
      trims: nextTrims,
      regionNotes: plan?.regionNotes,
      userRegionOverrides: plan?.userRegionOverrides,
    });
  }

  function removeTrimRule(regionName: string) {
    onUpdatePlan({
      omittedRegions: [...omittedSet],
      absorptions,
      trims: trims.filter((item) => item.regionName !== regionName),
      regionNotes: plan?.regionNotes,
      userRegionOverrides: plan?.userRegionOverrides,
    });
  }

  function commitTrimRatio(regionName: string) {
    const draftPct = trimRatioDrafts[regionName];
    if (draftPct === undefined) return;
    const current = trims.find((item) => item.regionName === regionName);
    if (!current) return;
    const nextRatio = Math.round(Math.min(SLOT_TRIM_MAX_RATIO, Math.max(SLOT_TRIM_MIN_RATIO, draftPct / 100)) * 100) / 100;
    if (Math.abs(nextRatio - current.trimRatio) >= 0.01) {
      updateTrimRule(regionName, { trimRatio: nextRatio });
    }
  }

  function confirmAddTrim() {
    const targetRegion = newTrimRegion || availableTrimCandidates[0]?.regionName;
    if (!targetRegion) return;
    const ratio = Math.round(Math.min(SLOT_TRIM_MAX_RATIO, Math.max(SLOT_TRIM_MIN_RATIO, newTrimRatioPct / 100)) * 100) / 100;
    const reason = newTrimReason.trim().slice(0, 48) || '手动裁去多余轮廓/垂摆';
    const nextRule: SlotTrimRule = {
      regionName: targetRegion,
      trimEdges: trimEdgesOfPreset(newTrimPreset),
      trimRatio: ratio,
      reason,
    };
    setNewTrimReason('');
    setAddingTrimOpen(false);
    onUpdatePlan({
      omittedRegions: [...omittedSet],
      absorptions,
      trims: [...trims.filter((item) => item.regionName !== targetRegion), nextRule],
      regionNotes: plan?.regionNotes,
      userRegionOverrides: plan?.userRegionOverrides,
    });
  }

  const busy = disabled || vlmBusy;
  const activeRuleSummary = [
    omittedSet.size > 0 ? `留空 ${omittedSet.size}` : '',
    absorptions.length > 0 ? `合并 ${absorptions.length}` : '',
    trims.length > 0 ? `缩减 ${trims.length}` : '',
  ].filter(Boolean).join(' · ');

  return (
    <section className="rs-align-card" data-reskin-slot-alignment data-open={expanded || undefined} aria-label="部件拓扑对齐与人工纠错">
      <div className="rs-align-head">
        <button
          type="button"
          className="rs-align-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <div className="rs-align-title">
            <strong>部件拓扑对齐</strong>
            <span className="rs-align-badge" data-verdict={verdict}>{VERDICT_BADGE[verdict]}</span>
            {activeRuleSummary && <span className="rs-align-stats-pill">{activeRuleSummary}</span>}
            <small className="rs-align-source">{sourceText}</small>
          </div>
          <span className="rs-align-expand-label">
            <span>{expanded ? '收起' : '手动调整'}</span>
            <ChevronDown size={14} className="rs-align-chevron" aria-hidden="true" />
          </span>
        </button>
        <div className="rs-align-actions">
          {vlmChoices.length > 1 && expanded && (
            <VlmModelSourceSelect
              choices={vlmChoices}
              selectedId={selectedVlmId}
              ariaLabel="选择拓扑判定视觉模型"
              className="rs-align-vlm-select"
              disabled={busy}
              showSingleTag={false}
              onSelect={(val) => {
                setSelectedVlmId(val);
                writePreferredVlmModelId(val);
              }}
            />
          )}
          <button
            type="button"
            className="rs-quiet rs-align-vlm-btn"
            data-reskin-run-slot-vlm
            disabled={busy}
            title="调用视觉模型对比新皮肤与原模板，自动判断多余留空、合并扩框与轮廓缩减"
            onClick={() => onRunVlm({ modelId: selectedVlmId || undefined, resetUserOverrides: true })}
          >
            <Sparkles size={12} aria-hidden="true" />
            {vlmBusy ? '判定中…' : 'AI 判定'}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="rs-align-body">
          <p className="rs-align-summary">{plan?.summary ?? '按 1:1 槽位重绘；可手动将多余装饰设为留空，或将多出配件合并到相邻部件。'}</p>

      {omittableGroups.length > 0 && (
        <div className="rs-align-block">
          <div className="rs-align-subhead">
            <span>可选装饰/外层槽位（点选切换「正常生成」或「留空写透明」，共 {omittableGroups.length} 组）</span>
            {omittedSet.size > 0 && (
              <button
                type="button"
                className="rs-quiet rs-align-mini-btn"
                disabled={busy}
                onClick={restoreAllOmitted}
              >
                <RotateCcw size={12} aria-hidden="true" />全部恢复生成
              </button>
            )}
          </div>
          <div className="rs-align-pills" role="group" aria-label="可选槽位留空开关">
            {omittableGroups.map(({ primary, members }) => {
              const isOmitted = members.every((m) => omittedSet.has(m.regionName));
              const altCount = members.length - 1;
              return (
                <button
                  key={primary.regionName}
                  type="button"
                  className="rs-align-pill"
                  data-reskin-omit-toggle={primary.regionName}
                  data-omitted={isOmitted || undefined}
                  aria-pressed={isOmitted}
                  disabled={busy}
                  title={isOmitted
                    ? `${primary.chineseLabel} (${primary.label}${altCount > 0 ? ` 含 ${altCount} 个切换帧` : ''}) 已设为留空跳过（不生成并写入全透明图集）；点击恢复生成`
                    : `${primary.chineseLabel} (${primary.label}${altCount > 0 ? ` 含 ${altCount} 个切换帧` : ''}) 当前正常生成；若新皮肤没有该部件，点击设为留空跳过`}
                  onClick={() => toggleOmitGroup(members, isOmitted)}
                >
                  {isOmitted ? <EyeOff size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
                  <strong>{primary.chineseLabel}</strong>
                  <small>{primary.label}{altCount > 0 ? ` +${altCount}` : ''}</small>
                  {isOmitted && <em className="rs-align-pill-tag">留空</em>}
                </button>
              );
            })}
          </div>
          <small className="rs-align-lock-hint">核心头/躯干/四肢槽位（{lockedCoreCount} 件）已加防断肢保护锁，始终保留生成。</small>
        </div>
      )}

      <div className="rs-align-block">
        <div className="rs-align-subhead">
          <span>新皮肤多出结构合并扩展（{absorptions.length} 处）</span>
          {!addingOpen && (
            <button
              type="button"
              className="rs-quiet rs-align-mini-btn"
              data-reskin-add-absorption
              disabled={busy || allHostCandidates.length === 0}
              onClick={() => setAddingOpen(true)}
            >
              <Plus size={12} aria-hidden="true" />添加合并扩展
            </button>
          )}
        </div>

        {absorptions.length > 0 && (
          <div className="rs-align-abs-list">
            {absorptions.map((rule) => {
              const draftVal = featureDrafts[rule.id] ?? rule.feature;
              const commitFeature = () => {
                const clean = draftVal.trim();
                if (clean && clean !== rule.feature) {
                  updateAbsorption(rule.id, { feature: clean.slice(0, 36) });
                } else if (!clean) {
                  setFeatureDrafts((prev) => ({ ...prev, [rule.id]: rule.feature }));
                }
              };
              return (
                <div key={rule.id} className="rs-align-abs-row" data-reskin-absorption-row={rule.id}>
                  <input
                    type="text"
                    className="rs-align-input"
                    aria-label="多出部件名称"
                    value={draftVal}
                    maxLength={36}
                    disabled={busy}
                    onChange={(e) => setFeatureDrafts((prev) => ({ ...prev, [rule.id]: e.target.value }))}
                    onBlur={commitFeature}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitFeature(); } }}
                  />
                  <span className="rs-align-arrow" aria-hidden="true">并入</span>
                  <select
                    className="rs-align-select"
                    aria-label="接收合并的宿主部件"
                    value={rule.hostRegion}
                    disabled={busy}
                    onChange={(e) => updateAbsorption(rule.id, { hostRegion: e.target.value })}
                  >
                    {allHostCandidates.map((d) => (
                      <option key={d.regionName} value={d.regionName}>
                        {d.chineseLabel} · {d.label}
                      </option>
                    ))}
                  </select>
                  <select
                    className="rs-align-select rs-align-select-tier"
                    aria-label="宿主部件扩框幅度"
                    value={rule.expandTier}
                    disabled={busy}
                    onChange={(e) => updateAbsorption(rule.id, { expandTier: e.target.value as SlotAlignmentExpandTier })}
                  >
                    {(Object.keys(TIER_LABELS) as SlotAlignmentExpandTier[]).map((tier) => (
                      <option key={tier} value={tier}>{TIER_LABELS[tier]}</option>
                    ))}
                  </select>
                  <select
                    className="rs-align-select rs-align-select-dir"
                    aria-label="扩框方向"
                    value={presetOfDirections(rule.directions)}
                    disabled={busy}
                    onChange={(e) => {
                      const dirs = directionsOfPreset(e.target.value as DirectionPresetKey);
                      updateAbsorption(rule.id, { directions: dirs.length ? dirs : undefined });
                    }}
                  >
                    {DIRECTION_PRESETS.map((p) => (
                      <option key={p.key} value={p.key}>{p.label}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="rs-quiet rs-align-del-btn"
                    aria-label={`移除合并项 ${rule.feature}`}
                    disabled={busy}
                    onClick={() => removeAbsorption(rule.id)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {addingOpen && (
          <div className="rs-align-add-row" data-reskin-absorption-adder>
            <input
              type="text"
              className="rs-align-input"
              aria-label="新增多出部件描述"
              placeholder="多出结构（如：左肩兽首护肩、腰间玉佩）"
              value={newFeature}
              maxLength={36}
              disabled={busy}
              onChange={(e) => setNewFeature(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && newFeature.trim()) { e.preventDefault(); confirmAddAbsorption(); } }}
            />
            <select
              className="rs-align-select"
              aria-label="选择并入宿主部件"
              value={newHost}
              disabled={busy}
              onChange={(e) => setNewHost(e.target.value)}
            >
              {allHostCandidates.map((d) => (
                <option key={d.regionName} value={d.regionName}>
                  并入：{d.chineseLabel} · {d.label}
                </option>
              ))}
            </select>
            <select
              className="rs-align-select rs-align-select-tier"
              aria-label="选择扩框幅度"
              value={newTier}
              disabled={busy}
              onChange={(e) => setNewTier(e.target.value as SlotAlignmentExpandTier)}
            >
              {(Object.keys(TIER_LABELS) as SlotAlignmentExpandTier[]).map((tier) => (
                <option key={tier} value={tier}>{TIER_LABELS[tier]}</option>
              ))}
            </select>
            <select
              className="rs-align-select rs-align-select-dir"
              aria-label="选择扩框方向"
              value={newDirPreset}
              disabled={busy}
              onChange={(e) => setNewDirPreset(e.target.value as DirectionPresetKey)}
            >
              {DIRECTION_PRESETS.map((p) => (
                <option key={p.key} value={p.key}>{p.label}</option>
              ))}
            </select>
            <button
              type="button"
              className="rs-send rs-align-confirm-btn"
              disabled={busy || !newFeature.trim()}
              onClick={confirmAddAbsorption}
            >
              应用重排
            </button>
            <button
              type="button"
              className="rs-quiet rs-align-mini-btn"
              disabled={busy}
              onClick={() => { setAddingOpen(false); setNewFeature(''); }}
            >
              取消
            </button>
          </div>
        )}
      </div>

      <div className="rs-align-block" data-reskin-trims-section>
        <div className="rs-align-subhead">
          <span>大模板部件轮廓缩减（{trims.length} 处）</span>
          {!addingTrimOpen && (
            <button
              type="button"
              className="rs-quiet rs-align-mini-btn"
              data-reskin-add-trim
              disabled={busy || availableTrimCandidates.length === 0}
              onClick={() => setAddingTrimOpen(true)}
            >
              <Scissors size={12} aria-hidden="true" />添加轮廓缩减
            </button>
          )}
        </div>

        {trims.length > 0 && (
          <div className="rs-align-abs-list">
            {trims.map((rule) => {
              const draftPct = trimRatioDrafts[rule.regionName] ?? Math.round(rule.trimRatio * 100);
              const draftReason = trimReasonDrafts[rule.regionName] ?? rule.reason;
              const commitReason = () => {
                const clean = draftReason.trim().slice(0, 48);
                if (clean && clean !== rule.reason) {
                  updateTrimRule(rule.regionName, { reason: clean });
                } else if (!clean) {
                  setTrimReasonDrafts((prev) => ({ ...prev, [rule.regionName]: rule.reason }));
                }
              };
              const rowOptions = trimCandidates.filter(
                (d) => d.regionName === rule.regionName || !trims.some((other) => other.regionName === d.regionName),
              );
              const desc = descriptorByRegion.get(rule.regionName);
              return (
                <div key={rule.regionName} className="rs-align-abs-row rs-align-trim-row" data-reskin-trim-row={rule.regionName}>
                  <select
                    className="rs-align-select"
                    aria-label="缩减轮廓部件"
                    value={rule.regionName}
                    disabled={busy}
                    onChange={(e) => {
                      const nextRn = e.target.value;
                      if (!nextRn || nextRn === rule.regionName) return;
                      const nextTrims = trims.map((item) => (
                        item.regionName === rule.regionName ? { ...item, regionName: nextRn } : item
                      ));
                      onUpdatePlan({
                        omittedRegions: [...omittedSet],
                        absorptions,
                        trims: nextTrims,
                        regionNotes: plan?.regionNotes,
                        userRegionOverrides: plan?.userRegionOverrides,
                      });
                    }}
                  >
                    {rowOptions.length > 0 ? rowOptions.map((d) => (
                      <option key={d.regionName} value={d.regionName}>
                        {d.chineseLabel} · {d.label}
                      </option>
                    )) : (
                      <option value={rule.regionName}>{desc ? `${desc.chineseLabel} · ${desc.label}` : rule.regionName}</option>
                    )}
                  </select>
                  <select
                    className="rs-align-select rs-align-select-dir"
                    aria-label="裁切方向"
                    value={trimPresetOfEdges(rule.trimEdges)}
                    disabled={busy}
                    onChange={(e) => updateTrimRule(rule.regionName, { trimEdges: trimEdgesOfPreset(e.target.value as TrimPresetKey) })}
                  >
                    {TRIM_PRESETS.map((p) => (
                      <option key={p.key} value={p.key}>{p.label}</option>
                    ))}
                  </select>
                  <label className="rs-align-trim-slider" title="裁去该方向的比例（受骨骼关节保护，不会切伤肘腕肩膝关节）">
                    <input
                      type="range"
                      min={Math.round(SLOT_TRIM_MIN_RATIO * 100)}
                      max={Math.round(SLOT_TRIM_MAX_RATIO * 100)}
                      step={1}
                      value={draftPct}
                      disabled={busy}
                      aria-label={`${desc?.chineseLabel ?? rule.regionName} 裁切比例`}
                      data-reskin-trim-slider={rule.regionName}
                      onChange={(e) => setTrimRatioDrafts((prev) => ({ ...prev, [rule.regionName]: Number(e.target.value) }))}
                      onPointerUp={() => commitTrimRatio(rule.regionName)}
                      onKeyUp={() => commitTrimRatio(rule.regionName)}
                      onBlur={() => commitTrimRatio(rule.regionName)}
                    />
                    <output>{draftPct}%</output>
                  </label>
                  <input
                    type="text"
                    className="rs-align-input rs-align-trim-reason"
                    aria-label="裁切说明"
                    value={draftReason}
                    maxLength={48}
                    disabled={busy}
                    onChange={(e) => setTrimReasonDrafts((prev) => ({ ...prev, [rule.regionName]: e.target.value }))}
                    onBlur={commitReason}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitReason(); } }}
                  />
                  <button
                    type="button"
                    className="rs-quiet rs-align-del-btn"
                    aria-label={`移除缩减项 ${desc?.chineseLabel ?? rule.regionName}`}
                    disabled={busy}
                    onClick={() => removeTrimRule(rule.regionName)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {addingTrimOpen && (
          <div className="rs-align-add-row rs-align-trim-row" data-reskin-trim-adder>
            <select
              className="rs-align-select"
              aria-label="选择要缩减的部件"
              value={newTrimRegion}
              disabled={busy}
              onChange={(e) => setNewTrimRegion(e.target.value)}
            >
              {availableTrimCandidates.map((d) => (
                <option key={d.regionName} value={d.regionName}>
                  {d.chineseLabel} · {d.label}
                </option>
              ))}
            </select>
            <select
              className="rs-align-select rs-align-select-dir"
              aria-label="选择裁切方向"
              value={newTrimPreset}
              disabled={busy}
              onChange={(e) => setNewTrimPreset(e.target.value as TrimPresetKey)}
            >
              {TRIM_PRESETS.map((p) => (
                <option key={p.key} value={p.key}>{p.label}</option>
              ))}
            </select>
            <label className="rs-align-trim-slider">
              <input
                type="range"
                min={Math.round(SLOT_TRIM_MIN_RATIO * 100)}
                max={Math.round(SLOT_TRIM_MAX_RATIO * 100)}
                step={1}
                value={newTrimRatioPct}
                disabled={busy}
                aria-label="新增裁切比例"
                onChange={(e) => setNewTrimRatioPct(Number(e.target.value))}
              />
              <output>{newTrimRatioPct}%</output>
            </label>
            <input
              type="text"
              className="rs-align-input rs-align-trim-reason"
              aria-label="裁切说明"
              placeholder="原因（可选，如：广袖改短护臂）"
              value={newTrimReason}
              maxLength={48}
              disabled={busy}
              onChange={(e) => setNewTrimReason(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); confirmAddTrim(); } }}
            />
            <button
              type="button"
              className="rs-send rs-align-confirm-btn"
              disabled={busy || !newTrimRegion}
              onClick={confirmAddTrim}
            >
              应用裁切
            </button>
            <button
              type="button"
              className="rs-quiet rs-align-mini-btn"
              disabled={busy}
              onClick={() => { setAddingTrimOpen(false); setNewTrimReason(''); }}
            >
              取消
            </button>
          </div>
        )}
      </div>
        </div>
      )}
    </section>
  );
}
