import { useState } from 'react';
import { X } from 'lucide-react';
import type { SkelDoc } from '../../core/skel/codec.ts';
import { CORE_BONE_ROLES, type CoreBoneRole, type RigProfile } from '../../core/rig/types.ts';

type Props = {
  doc: SkelDoc;
  profile: RigProfile;
  onSave: (next: RigProfile) => Promise<void>;
  onClose: () => void;
};

const ROLE_LABELS: Record<CoreBoneRole, string> = {
  root: 'root 根骨',
  pelvis: 'pelvis 骨盆重心',
  torso: 'torso 下躯干',
  chest: 'chest 胸腔',
  neck: 'neck 颈',
  head: 'head 头',
  l_upper_arm: '前/左大臂',
  l_forearm: '前/左小臂',
  l_hand: '前/左手',
  r_upper_arm: '后/右大臂',
  r_forearm: '后/右小臂',
  r_hand: '后/右手',
  l_thigh: '前/左大腿',
  l_shin: '前/左小腿',
  l_foot: '前/左脚',
  l_toe: '前/左脚尖',
  r_thigh: '后/右大腿',
  r_shin: '后/右小腿',
  r_foot: '后/右脚',
  r_toe: '后/右脚尖',
  weapon_root: '武器根骨',
  weapon_tip: '武器尖端',
};

export function RigProfileDialog({ doc, profile, onSave, onClose }: Props) {
  const [draft, setDraft] = useState<RigProfile>(() => structuredClone(profile));
  const [saving, setSaving] = useState(false);

  const setRole = (role: CoreBoneRole, value: string) => {
    const next = structuredClone(draft);
    if (value === '') delete next.roles[role];
    else next.roles[role] = Number(value);
    setDraft(next);
  };

  const setChainProp = (idx: number, key: 'stiffness' | 'damping' | 'lagGain' | 'maxAngleDeg', val: number) => {
    const next = structuredClone(draft);
    next.secondaryChains[idx][key] = val;
    setDraft(next);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({ ...draft, confirmedByUser: true });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ms-modal-backdrop" role="dialog" aria-modal="true" aria-label="骨架语义画像标定">
      <div className="ms-modal wide">
        <div className="ms-modal-head">
          <h2>骨架语义画像 · {draft.templateId}（{doc.bones.length} 骨 / {doc.slots.length} slot）</h2>
          <button type="button" className="ms-icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
        </div>
        <div className="ms-row" style={{ marginBottom: 10 }}>
          <label>
            默认朝向
            <select value={draft.facing} onChange={(e) => setDraft({ ...draft, facing: e.target.value as 'right' | 'left' })}>
              <option value="right">朝右（SA 常见）</option>
              <option value="left">朝左</option>
            </select>
          </label>
          <label>
            地面基准 groundY
            <input type="number" value={Number(draft.groundY.toFixed(1))} onChange={(e) => setDraft({ ...draft, groundY: Number(e.target.value) })} />
          </label>
          <div className="ms-muted" style={{ alignSelf: 'end', paddingBottom: 6 }}>
            SA 挂点骨：{draft.anchors.map((a) => `${a.name}(#${a.boneIndex})`).join('、') || '无'}
          </div>
        </div>

        <div className="ms-rig-grid">
          <section>
            <h3>核心运动骨（AI 编排）</h3>
            <div className="ms-roles-list">
              {CORE_BONE_ROLES.map((role) => (
                <label key={role} className="ms-role-item">
                  <span>{ROLE_LABELS[role]}</span>
                  <select value={draft.roles[role] ?? ''} onChange={(e) => setRole(role, e.target.value)}>
                    <option value="">未绑定</option>
                    {doc.bones.map((b, i) => (
                      <option key={i} value={i}>#{i} {b.name || '(匿名)'}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </section>
          <section>
            <h3>次级物理自动烘链（{draft.secondaryChains.length} 条）</h3>
            <div className="ms-chains-list">
              {draft.secondaryChains.map((ch, idx) => (
                <div key={ch.id} className="ms-chain-card">
                  <div className="ms-chain-title">
                    <strong>{ch.label}</strong>
                    <span className="ms-badge-muted">{ch.kind} · {ch.bones.length} 骨</span>
                  </div>
                  <div className="ms-muted small">{ch.bones.map((b) => `#${b}:${doc.bones[b]?.name ?? ''}`).join(' → ')}</div>
                  <div className="ms-sliders-mini">
                    <label>刚度 {ch.stiffness.toFixed(2)}<input type="range" min={0.05} max={0.95} step={0.02} value={ch.stiffness} onChange={(e) => setChainProp(idx, 'stiffness', Number(e.target.value))} /></label>
                    <label>阻尼 {ch.damping.toFixed(2)}<input type="range" min={0.05} max={0.95} step={0.02} value={ch.damping} onChange={(e) => setChainProp(idx, 'damping', Number(e.target.value))} /></label>
                    <label>滞后 {ch.lagGain.toFixed(2)}<input type="range" min={0} max={2} step={0.05} value={ch.lagGain} onChange={(e) => setChainProp(idx, 'lagGain', Number(e.target.value))} /></label>
                    <label>限角 {ch.maxAngleDeg}°<input type="range" min={5} max={50} step={1} value={ch.maxAngleDeg} onChange={(e) => setChainProp(idx, 'maxAngleDeg', Number(e.target.value))} /></label>
                  </div>
                </div>
              ))}
              {!draft.secondaryChains.length && <p className="ms-muted">未检测到次级物理链。</p>}
            </div>
            <h3 style={{ marginTop: 12 }}>隐藏/特效保护槽位</h3>
            <p className="ms-muted small">{draft.hiddenSlotNames.join('、') || '无'}</p>
          </section>
        </div>

        <div className="ms-modal-foot">
          <div style={{ flex: 1 }} />
          <button type="button" className="ms-btn ghost" onClick={onClose}>取消</button>
          <button type="button" className="ms-btn primary" onClick={handleSave} disabled={saving}>
            {saving ? '保存中…' : '确认并缓存画像'}
          </button>
        </div>
      </div>
    </div>
  );
}
