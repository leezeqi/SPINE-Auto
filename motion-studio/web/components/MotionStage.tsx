import { Pause, Play, Repeat } from 'lucide-react';
import type { RigProfile } from '../../core/rig/types.ts';
import type { MotionSpec } from '../../core/motion-spec/types.ts';
import type { VideoExtractResult } from '../video/extractor';
import type { Mode } from '../workflow/motionWorkflow';
import type { LoadedTemplate } from '../workflow/templateTransfer';
import { SpineViewport } from './SpineViewport';

export interface LeftViewportSpec {
  title: string;
  skel: Uint8Array;
  atlas: string;
  pages: Record<string, Blob>;
  anim: string;
  rig: RigProfile;
}

export interface MotionStageProps {
  mode: Mode;
  videoData: VideoExtractResult | null;
  leftView: LeftViewportSpec | null;
  target: LoadedTemplate | null;
  activeSpec: MotionSpec | null;
  compiledBytes: Uint8Array | null;
  baseAnim: string;
  showOverlay: boolean;
  onToggleOverlay: () => void;
  timeSec: number;
  onScrubTime: (sec: number) => void;
  playing: boolean;
  onTogglePlaying: () => void;
  playSpeed: number;
  onChangePlaySpeed: (speed: number) => void;
  maxPlayDur: number;
  onLeftDuration: (dur: number) => void;
  onRightDuration: (dur: number) => void;
  speedScale: number;
  onChangeSpeedScale: (val: number) => void;
  ampScale: number;
  onChangeAmpScale: (val: number) => void;
  elasticity: number;
  onChangeElasticity: (val: number) => void;
  lagScale: number;
  onChangeLagScale: (val: number) => void;
  loopOverride: boolean;
  onToggleLoopOverride: () => void;
  onZoomSheet: (url: string) => void;
}

export function MotionStage({
  mode,
  videoData,
  leftView,
  target,
  activeSpec,
  compiledBytes,
  baseAnim,
  showOverlay,
  onToggleOverlay,
  timeSec,
  onScrubTime,
  playing,
  onTogglePlaying,
  playSpeed,
  onChangePlaySpeed,
  maxPlayDur,
  onLeftDuration,
  onRightDuration,
  speedScale,
  onChangeSpeedScale,
  ampScale,
  onChangeAmpScale,
  elasticity,
  onChangeElasticity,
  lagScale,
  onChangeLagScale,
  loopOverride,
  onToggleLoopOverride,
  onZoomSheet,
}: MotionStageProps) {
  return (
    <main className="ms-center">
      <div className="ms-viewports">
        {mode === 'video' && videoData ? (
          <div className="ms-viewport">
            <div className="ms-viewport-head">
              <span>参考视频关键帧</span>
              <span className="ms-badge-muted">{videoData.clipDuration.toFixed(2)}s / {videoData.frames.length} 帧</span>
            </div>
            <div className="ms-canvas-wrap" style={{ display: 'grid', placeItems: 'center', padding: 10 }}>
              <img
                src={videoData.contactSheetDataUrl}
                alt="参考视频"
                style={{ maxWidth: '100%', maxHeight: '100%', borderRadius: 6, cursor: 'zoom-in' }}
                onClick={() => onZoomSheet(videoData.contactSheetDataUrl)}
              />
            </div>
          </div>
        ) : (
          <SpineViewport
            title={leftView?.title || '原版预览'}
            skelBytes={leftView?.skel ?? null}
            atlasText={leftView?.atlas ?? ''}
            pages={leftView?.pages ?? {}}
            animationName={leftView?.anim ?? ''}
            rig={leftView?.rig ?? null}
            showOverlay={showOverlay}
            timeSec={timeSec}
            loop={loopOverride}
            onDuration={onLeftDuration}
          />
        )}

        <SpineViewport
          title={activeSpec ? `AI 生成 · ${activeSpec.name}` : 'AI 预览（等待生成）'}
          skelBytes={compiledBytes ?? target?.skelBytes ?? null}
          atlasText={target?.atlasText ?? ''}
          pages={target?.pages ?? {}}
          animationName={activeSpec ? activeSpec.name : baseAnim}
          rig={target?.rig ?? null}
          showOverlay={showOverlay}
          timeSec={timeSec}
          loop={loopOverride}
          onDuration={onRightDuration}
        />
      </div>

      <div className="ms-controls-bar">
        <button type="button" className="ms-btn" onClick={onTogglePlaying}>
          {playing ? <Pause size={14} /> : <Play size={14} />}
          {playing ? '暂停' : '播放'}
        </button>
        <input
          type="range"
          min={0}
          max={maxPlayDur}
          step={0.01}
          value={Math.min(timeSec, maxPlayDur)}
          onChange={(e) => onScrubTime(Number(e.target.value))}
          style={{ flex: 1 }}
        />
        <span className="ms-badge-muted">{timeSec.toFixed(2)}s</span>
        <select style={{ width: 80 }} value={playSpeed} onChange={(e) => onChangePlaySpeed(Number(e.target.value))}>
          <option value={0.25}>0.25x</option>
          <option value={0.5}>0.5x</option>
          <option value={1}>1.0x</option>
          <option value={1.5}>1.5x</option>
        </select>
        <button type="button" className={`ms-btn ${showOverlay ? 'primary' : 'ghost'}`} onClick={onToggleOverlay}>
          骨骼/挂点线
        </button>
      </div>

      {/* Zero-API-cost live tuning sliders */}
      <div className="ms-tune-card">
        <label className="ms-tune-item">
          <span>速度 <strong>{speedScale.toFixed(2)}x</strong></span>
          <input type="range" min={0.5} max={1.8} step={0.05} value={speedScale} onChange={(e) => onChangeSpeedScale(Number(e.target.value))} disabled={!activeSpec} />
        </label>
        <label className="ms-tune-item">
          <span>幅度 <strong>{ampScale.toFixed(2)}x</strong></span>
          <input type="range" min={0.4} max={1.8} step={0.05} value={ampScale} onChange={(e) => onChangeAmpScale(Number(e.target.value))} disabled={!activeSpec} />
        </label>
        <label className="ms-tune-item">
          <span>飘带/拂尘弹性 <strong>{elasticity.toFixed(2)}</strong></span>
          <input type="range" min={0} max={2} step={0.05} value={elasticity} onChange={(e) => onChangeElasticity(Number(e.target.value))} disabled={!activeSpec} />
        </label>
        <label className="ms-tune-item">
          <span>物理滞后 <strong>{lagScale.toFixed(2)}</strong></span>
          <input type="range" min={0} max={2} step={0.05} value={lagScale} onChange={(e) => onChangeLagScale(Number(e.target.value))} disabled={!activeSpec} />
        </label>
        <label className="ms-tune-item" style={{ justifyContent: 'center' }}>
          <span><Repeat size={12} style={{ verticalAlign: 'middle' }} /> 循环首尾闭合</span>
          <button type="button" className={`ms-btn ${loopOverride ? 'primary' : 'ghost'}`} disabled={!activeSpec} onClick={onToggleLoopOverride}>
            {loopOverride ? '循环：开' : '单次：关'}
          </button>
        </label>
      </div>
    </main>
  );
}
