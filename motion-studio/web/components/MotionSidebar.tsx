import type { RefObject } from 'react';
import { Clapperboard, LoaderCircle, Trash2, Upload } from 'lucide-react';
import { animationDuration } from '../../core/skel/timeline.ts';
import type { SavedMotionRecord, TemplateSummary } from '../api';
import type { VideoExtractResult } from '../video/extractor';
import { MODE_META, SA_ACTION_PRESETS, type Mode } from '../workflow/motionWorkflow';
import type { LoadedTemplate } from '../workflow/templateTransfer';

export interface MotionSidebarProps {
  mode: Mode;
  onChangeMode: (mode: Mode) => void;
  templates: TemplateSummary[];
  target: LoadedTemplate | null;
  onSelectTargetTemplate: (id: string) => void;
  uploadInputRef: RefObject<HTMLInputElement | null>;
  onUploadCustomTemplate: (files: FileList | null) => void;
  baseAnim: string;
  onSelectBaseAnim: (name: string) => void;
  sourceTpl: LoadedTemplate | null;
  onSelectSourceTemplate: (id: string) => void;
  sourceAnim: string;
  onSelectSourceAnim: (name: string) => void;
  mirrorRetarget: boolean;
  onChangeMirrorRetarget: (mirror: boolean) => void;
  onApplySaPreset: (preset: { name: string; loop: boolean; dur: number; prompt: string }) => void;
  videoFile: File | null;
  onChangeVideoFile: (file: File | null) => void;
  videoStart: number;
  onChangeVideoStart: (val: number) => void;
  videoEnd: number;
  onChangeVideoEnd: (val: number) => void;
  extractingVideo: boolean;
  onExtractVideo: () => void;
  videoData: VideoExtractResult | null;
  onZoomSheet: (url: string) => void;
  savedMotions: SavedMotionRecord[];
  activeSpecName?: string;
  onLoadSavedMotion: (motion: SavedMotionRecord) => void;
  onDeleteSavedMotion: (motion: SavedMotionRecord) => void;
}

export function MotionSidebar({
  mode,
  onChangeMode,
  templates,
  target,
  onSelectTargetTemplate,
  uploadInputRef,
  onUploadCustomTemplate,
  baseAnim,
  onSelectBaseAnim,
  sourceTpl,
  onSelectSourceTemplate,
  sourceAnim,
  onSelectSourceAnim,
  mirrorRetarget,
  onChangeMirrorRetarget,
  onApplySaPreset,
  videoFile,
  onChangeVideoFile,
  videoStart,
  onChangeVideoStart,
  videoEnd,
  onChangeVideoEnd,
  extractingVideo,
  onExtractVideo,
  videoData,
  onZoomSheet,
  savedMotions,
  activeSpecName,
  onLoadSavedMotion,
  onDeleteSavedMotion,
}: MotionSidebarProps) {
  return (
    <aside className="ms-panel">
      <div className="ms-sec">
        <div className="ms-sec-title"><span>创作模式</span></div>
        <div className="ms-modes">
          {MODE_META.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" className={`ms-mode-btn ${mode === id ? 'active' : ''}`} onClick={() => onChangeMode(id)}>
              <Icon size={14} />{label}
            </button>
          ))}
        </div>
      </div>

      <div className="ms-sec">
        <div className="ms-sec-title">
          <span>目标角色模板</span>
          <button type="button" className="ms-chip" onClick={() => uploadInputRef.current?.click()} title="上传 SA 工程或其他 .skel/.atlas/.png">
            <Upload size={11} /> 导入
          </button>
          <input
            ref={uploadInputRef}
            type="file"
            multiple
            accept=".skel,.bytes,.atlas,.txt,.png,.jpg,.jpeg"
            hidden
            onChange={(e) => onUploadCustomTemplate(e.target.files)}
          />
        </div>
        <select value={target?.summary.id ?? ''} onChange={(e) => onSelectTargetTemplate(e.target.value)}>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.id}{t.recommended ? '（推荐试验田）' : ''}{t.source === 'custom' ? ' [自导入]' : ''}
            </option>
          ))}
        </select>
        {target && (
          <div className="ms-muted small">
            {target.doc.version} · {target.doc.bones.length} 骨 · {target.doc.animations.length} 动作 · 物理链 {target.rig.secondaryChains.length} 条 · SA挂点 {target.rig.anchors.length}/3
          </div>
        )}
      </div>

      {mode === 'variant' && target && (
        <div className="ms-sec">
          <div className="ms-sec-title"><span>基准原动作</span></div>
          <div className="ms-list">
            {target.doc.animations.map((a) => (
              <button key={a.name} type="button" className={`ms-list-item ${baseAnim === a.name ? 'active' : ''}`} onClick={() => onSelectBaseAnim(a.name ?? '')}>
                <span>{a.name}</span>
                <span className="ms-badge-muted">{animationDuration(a).toFixed(2)}s</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {mode === 'retarget' && (
        <div className="ms-sec">
          <div className="ms-sec-title"><span>源模板与源动作</span></div>
          <select value={sourceTpl?.summary.id ?? ''} onChange={(e) => onSelectSourceTemplate(e.target.value)}>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.id}</option>)}
          </select>
          {sourceTpl && (
            <select value={sourceAnim} onChange={(e) => onSelectSourceAnim(e.target.value)}>
              {sourceTpl.doc.animations.map((a) => (
                <option key={a.name} value={a.name ?? ''}>{a.name}（{animationDuration(a).toFixed(2)}s）</option>
              ))}
            </select>
          )}
          <label style={{ flexDirection: 'row', alignItems: 'center', gap: 6, color: 'var(--text)' }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={mirrorRetarget} onChange={(e) => onChangeMirrorRetarget(e.target.checked)} />
            左右镜像翻转迁移
          </label>
        </div>
      )}

      {mode === 'text' && (
        <div className="ms-sec">
          <div className="ms-sec-title"><span>SA 标准动作预设</span></div>
          <div className="ms-chips">
            {SA_ACTION_PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                className="ms-chip"
                onClick={() => onApplySaPreset(p)}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {mode === 'video' && (
        <div className="ms-sec">
          <div className="ms-sec-title"><span>参考视频（浏览器零 ffmpeg 抽帧）</span></div>
          <div className="ms-video-box">
            <input
              type="file"
              accept="video/mp4,video/webm,video/quicktime"
              onChange={(e) => onChangeVideoFile(e.target.files?.[0] ?? null)}
            />
            <div className="ms-row">
              <label style={{ flex: 1 }}>起(s)<input type="number" step={0.1} min={0} value={videoStart} onChange={(e) => onChangeVideoStart(Number(e.target.value))} /></label>
              <label style={{ flex: 1 }}>止(s)<input type="number" step={0.1} min={0.2} value={videoEnd} onChange={(e) => onChangeVideoEnd(Number(e.target.value))} /></label>
            </div>
            <button type="button" className="ms-btn" disabled={!videoFile || extractingVideo} onClick={onExtractVideo}>
              {extractingVideo ? <LoaderCircle size={14} className="spin" /> : <Clapperboard size={14} />}
              抽取关键帧拼图
            </button>
            {videoData && (
              <img src={videoData.contactSheetDataUrl} alt="参考视频抽帧" className="ms-sheet-thumb" onClick={() => onZoomSheet(videoData.contactSheetDataUrl)} />
            )}
          </div>
        </div>
      )}

      <div className="ms-sec" style={{ marginTop: 'auto' }}>
        <div className="ms-sec-title"><span>已保存的 AI 动作（{savedMotions.length}）</span></div>
        <div className="ms-list">
          {savedMotions.map((m) => (
            <div key={m.id} className={`ms-list-item ${activeSpecName === m.spec.name ? 'active' : ''}`} onClick={() => onLoadSavedMotion(m)}>
              <div style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {m.spec.name}
                <div className="ms-muted small">{m.mode} · 体检 {m.qa.score}</div>
              </div>
              <button
                type="button"
                className="ms-icon-btn"
                onClick={(e) => { e.stopPropagation(); onDeleteSavedMotion(m); }}
                title="删除"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          {!savedMotions.length && <p className="ms-muted small">暂无记录，先生成一条试试。</p>}
        </div>
      </div>
    </aside>
  );
}
