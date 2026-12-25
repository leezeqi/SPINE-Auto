import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bone, Moon, Settings2, Sun } from 'lucide-react';
import type { RigProfile } from '../core/rig/types.ts';
import { isLikelyLoopAnimation } from '../core/motion-spec/extract.ts';
import type { MotionSpec } from '../core/motion-spec/types.ts';
import type { QaReport } from '../core/qa/gate.ts';
import { studioApi, type SavedMotionRecord, type StudioConfig, type TemplateSummary } from './api';
import { extractVideoFrames, type VideoExtractResult } from './video/extractor';
import { SettingsDialog } from './components/SettingsDialog';
import { RigProfileDialog } from './components/RigProfileDialog';
import { MotionSidebar } from './components/MotionSidebar';
import { MotionStage } from './components/MotionStage';
import { MotionInspector } from './components/MotionInspector';
import { usePlaybackClock } from './hooks/usePlaybackClock';
import {
  exportMotionZip,
  loadTemplateWithRig,
  uploadCustomTemplateFiles,
  type LoadedTemplate,
} from './workflow/templateTransfer';
import {
  VARIANT_PRESETS,
  buildLocalPreviewSpec,
  compileAndEvaluateMotion,
  runAiMotionGeneration,
  type Mode,
  type ReviewEntry,
} from './workflow/motionWorkflow';

export function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (localStorage.getItem('ms-theme') === 'light' ? 'light' : 'dark'));
  const [config, setConfig] = useState<StudioConfig | null>(null);
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [target, setTarget] = useState<LoadedTemplate | null>(null);
  const [sourceTpl, setSourceTpl] = useState<LoadedTemplate | null>(null);
  const [savedMotions, setSavedMotions] = useState<SavedMotionRecord[]>([]);
  const [mode, setMode] = useState<Mode>('variant');
  const [baseAnim, setBaseAnim] = useState('attack');
  const [sourceAnim, setSourceAnim] = useState('attack');
  const [mirrorRetarget, setMirrorRetarget] = useState(false);
  const [targetActionName, setTargetActionName] = useState('attack_var_1');
  const [targetLoop, setTargetLoop] = useState(false);
  const [targetDuration, setTargetDuration] = useState(1.2);
  const [maxReviewRounds, setMaxReviewRounds] = useState(2);
  const [prompt, setPrompt] = useState(VARIANT_PRESETS[0]);

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoStart, setVideoStart] = useState(0);
  const [videoEnd, setVideoEnd] = useState(2.5);
  const [videoData, setVideoData] = useState<VideoExtractResult | null>(null);
  const [extractingVideo, setExtractingVideo] = useState(false);

  // Active generated motion & zero-API-cost post-tuning state.
  const [activeSpec, setActiveSpec] = useState<MotionSpec | null>(null);
  const [compiledBytes, setCompiledBytes] = useState<Uint8Array | null>(null);
  const [qa, setQa] = useState<QaReport | null>(null);
  const [reviews, setReviews] = useState<ReviewEntry[]>([]);
  const [speedScale, setSpeedScale] = useState(1);
  const [ampScale, setAmpScale] = useState(1);
  const [elasticity, setElasticity] = useState(1);
  const [lagScale, setLagScale] = useState(1);
  const [loopOverride, setLoopOverride] = useState(false);

  // Playback sync.
  const [playing, setPlaying] = useState(true);
  const [playSpeed, setPlaySpeed] = useState(1);
  const [timeSec, setTimeSec] = useState(0);
  const [leftDur, setLeftDur] = useState(1.2);
  const [rightDur, setRightDur] = useState(1.2);
  const [showOverlay, setShowOverlay] = useState(true);

  // Workflow & UI dialogs.
  const [running, setRunning] = useState(false);
  const [stageText, setStageText] = useState('');
  const [error, setError] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [showRigEditor, setShowRigEditor] = useState(false);
  const [zoomSheet, setZoomSheet] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('ms-theme', theme);
  }, [theme]);

  const refreshTemplates = useCallback(async (selectId?: string) => {
    const [{ templates: list }, cfg] = await Promise.all([studioApi.listTemplates(), studioApi.getConfig()]);
    setTemplates(list);
    setConfig(cfg);
    setMaxReviewRounds(cfg.defaultMaxReviewRounds);
    const chosen = list.find((t) => t.id === selectId) ?? list.find((t) => t.id === '205张让') ?? list[0];
    if (chosen) {
      const loaded = await loadTemplateWithRig(chosen);
      setTarget(loaded);
      const preferred = loaded.doc.animations.find((a) => a.name === 'attack')?.name ?? loaded.doc.animations[0]?.name ?? '';
      setBaseAnim(preferred);
      setLoopOverride(isLikelyLoopAnimation(preferred));
      setTargetLoop(isLikelyLoopAnimation(preferred));
      const { motions } = await studioApi.listMotions(chosen.id);
      setSavedMotions(motions);
      // Preselect a different source template for retargeting convenience.
      const alt = list.find((t) => t.id === '6025关羽') ?? list.find((t) => t.id !== chosen.id);
      if (alt) {
        const srcLoaded = await loadTemplateWithRig(alt);
        setSourceTpl(srcLoaded);
        setSourceAnim(srcLoaded.doc.animations.find((a) => a.name === 'attack')?.name ?? srcLoaded.doc.animations[0]?.name ?? '');
      }
    }
  }, []);

  useEffect(() => {
    refreshTemplates().catch((err) => setError(`初始化失败：${err instanceof Error ? err.message : String(err)}`));
  }, [refreshTemplates]);

  const selectTargetTemplate = async (id: string) => {
    const tpl = templates.find((t) => t.id === id);
    if (!tpl) return;
    setError('');
    try {
      const loaded = await loadTemplateWithRig(tpl);
      setTarget(loaded);
      const preferred = loaded.doc.animations.find((a) => a.name === 'attack')?.name ?? loaded.doc.animations[0]?.name ?? '';
      setBaseAnim(preferred);
      setActiveSpec(null);
      setCompiledBytes(null);
      setQa(null);
      setReviews([]);
      const { motions } = await studioApi.listMotions(id);
      setSavedMotions(motions);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const selectSourceTemplate = async (id: string) => {
    const tpl = templates.find((t) => t.id === id);
    if (!tpl) return;
    try {
      const loaded = await loadTemplateWithRig(tpl);
      setSourceTpl(loaded);
      setSourceAnim(loaded.doc.animations.find((a) => a.name === 'attack')?.name ?? loaded.doc.animations[0]?.name ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  // Switch default suggested action name & reset playback clock when mode or animation changes.
  useEffect(() => {
    setTimeSec(0);
    if (mode === 'variant') {
      setTargetActionName(`${baseAnim || 'attack'}_var_1`);
      setTargetLoop(isLikelyLoopAnimation(baseAnim));
      setLoopOverride(isLikelyLoopAnimation(baseAnim));
    } else if (mode === 'retarget') {
      setTargetActionName(`${sourceAnim || 'attack'}_from_${sourceTpl?.summary.id.replace(/[^\w\u4e00-\u9fa5]/gu, '') || 'src'}`.slice(0, 40));
    } else if (mode === 'text') {
      setTargetActionName('skill2');
      setTargetLoop(false);
      setLoopOverride(false);
    } else {
      setTargetActionName('video_motion_1');
      setTargetLoop(false);
      setLoopOverride(false);
    }
  }, [mode, baseAnim, sourceAnim, sourceTpl?.summary.id]);

  // Real-time local recompile whenever activeSpec or post-tuning sliders change (zero API cost).
  useEffect(() => {
    if (!target || !activeSpec) return;
    try {
      const { bytes, report } = compileAndEvaluateMotion(target, activeSpec, {
        speed: speedScale,
        amp: ampScale,
        elasticity,
        lag: lagScale,
        loop: loopOverride,
      });
      setCompiledBytes(bytes);
      setQa(report);
    } catch (err) {
      setError(`本地编译失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [target, activeSpec, speedScale, ampScale, elasticity, lagScale, loopOverride]);

  const handleLocalPreview = () => {
    if (!target) return;
    setError('');
    try {
      const spec = buildLocalPreviewSpec({
        target,
        sourceTpl,
        mode,
        baseAnim,
        sourceAnim,
        targetActionName,
        mirrorRetarget,
      });
      setReviews([]);
      setLoopOverride(spec.loop);
      setSpeedScale(1);
      setAmpScale(1);
      setElasticity(1.15);
      setLagScale(1.15);
      setActiveSpec(spec);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExtractVideo = async (file?: File) => {
    const f = file ?? videoFile;
    if (!f) return;
    setExtractingVideo(true);
    setError('');
    try {
      const res = await extractVideoFrames(f, { startSec: videoStart, endSec: videoEnd, sampleCount: 8 });
      setVideoData(res);
      setTargetDuration(Number(Math.min(5, Math.max(0.4, res.clipDuration)).toFixed(2)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExtractingVideo(false);
    }
  };

  const handleGenerateWithAi = async () => {
    if (!target) return;
    if (!config?.hasApiKey) {
      setShowSettings(true);
      setError('请先在「API 设置」填写中转站 Key（gpt-6.3-astra / OpenAI Responses）');
      return;
    }
    if (mode === 'video' && !videoData) {
      setError('请先上传参考视频并完成抽帧');
      return;
    }
    if (mode === 'retarget' && !sourceTpl) {
      setError('请先选择源模板');
      return;
    }

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    setError('');
    setReviews([]);

    try {
      const savedMotion = await runAiMotionGeneration({
        mode,
        target,
        sourceTpl,
        baseAnim,
        sourceAnim,
        mirrorRetarget,
        targetActionName,
        targetLoop,
        targetDuration,
        maxReviewRounds,
        prompt,
        videoData,
        videoFileName: videoFile?.name,
        signal: ctrl.signal,
        onStage: setStageText,
        onDraftReady: (spec, bytes, report) => {
          setSpeedScale(1);
          setAmpScale(1);
          setElasticity(1);
          setLagScale(1);
          setLoopOverride(spec.loop);
          setActiveSpec(spec);
          setCompiledBytes(bytes);
          setQa(report);
        },
        onReviewUpdate: setReviews,
      });
      setSavedMotions((prev) => [savedMotion, ...prev]);
      setStageText('');
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || ctrl.signal.aborted) {
        setError('已取消生成。');
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setRunning(false);
      setStageText('');
      abortRef.current = null;
    }
  };

  const handleUploadCustomTemplate = async (files: FileList | null) => {
    if (!files?.length) return;
    setError('');
    try {
      const createdId = await uploadCustomTemplateFiles(files);
      await refreshTemplates(createdId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportZip = async () => {
    if (!target || !compiledBytes || !activeSpec) return;
    await exportMotionZip({ target, compiledBytes, activeSpec, qa });
  };

  const handleSaveRigProfile = async (next: RigProfile) => {
    if (!target) return;
    await studioApi.saveRigProfile(target.summary.id, next);
    setTarget({ ...target, rig: next });
    setTemplates((prev) => prev.map((t) => (t.id === target.summary.id ? { ...t, hasConfirmedProfile: true } : t)));
  };

  const loadSavedMotion = (m: SavedMotionRecord) => {
    setMode(m.mode);
    setPrompt(m.prompt);
    setTargetActionName(m.spec.name);
    setTargetLoop(m.spec.loop);
    setLoopOverride(m.spec.loop);
    setSpeedScale(1);
    setAmpScale(1);
    setElasticity(1);
    setLagScale(1);
    setReviews(m.reviews);
    setActiveSpec(m.spec);
  };

  const deleteSavedMotion = async (m: SavedMotionRecord) => {
    if (!target) return;
    await studioApi.deleteMotion(target.summary.id, m.id);
    setSavedMotions((prev) => prev.filter((x) => x.id !== m.id));
  };

  const maxPlayDur = useMemo(() => Math.max(0.1, rightDur || leftDur || 1), [rightDur, leftDur]);
  usePlaybackClock({ playing, playSpeed, loopOverride, maxPlayDur, setTimeSec });

  const leftView = mode === 'retarget' && sourceTpl
    ? { title: `源动作 · ${sourceTpl.summary.id}`, skel: sourceTpl.skelBytes, atlas: sourceTpl.atlasText, pages: sourceTpl.pages, anim: sourceAnim, rig: sourceTpl.rig }
    : target
      ? { title: `原版 · ${target.summary.id}`, skel: target.skelBytes, atlas: target.atlasText, pages: target.pages, anim: baseAnim, rig: target.rig }
      : null;

  return (
    <div className="ms-shell">
      <header className="ms-topbar">
        <div className="ms-brand">
          <span className="ms-brand-dot">动</span>
          <span>AI Spine 动作工坊</span>
        </div>
        <span className="ms-isolation-tag">完全隔离 · 端口 5180 · 零侵入换皮包</span>
        <div style={{ flex: 1 }} />
        <span className="ms-muted small">
          模型：<code>{config?.model || 'gpt-6.3-astra'}</code> · {config?.hasApiKey ? <span className="ms-pill-ok">已配 Key</span> : <span className="ms-pill-warn">未配 Key</span>}
        </span>
        <button type="button" className="ms-btn ghost" onClick={() => setShowRigEditor(true)} disabled={!target}>
          <Bone size={14} />骨架标定
        </button>
        <button type="button" className="ms-btn ghost" onClick={() => setShowSettings(true)}>
          <Settings2 size={14} />API 设置
        </button>
        <button type="button" className="ms-icon-btn" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))} title="切换明暗主题">
          {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </header>

      <div className="ms-body">
        <MotionSidebar
          mode={mode}
          onChangeMode={setMode}
          templates={templates}
          target={target}
          onSelectTargetTemplate={selectTargetTemplate}
          uploadInputRef={uploadInputRef}
          onUploadCustomTemplate={handleUploadCustomTemplate}
          baseAnim={baseAnim}
          onSelectBaseAnim={setBaseAnim}
          sourceTpl={sourceTpl}
          onSelectSourceTemplate={selectSourceTemplate}
          sourceAnim={sourceAnim}
          onSelectSourceAnim={setSourceAnim}
          mirrorRetarget={mirrorRetarget}
          onChangeMirrorRetarget={setMirrorRetarget}
          onApplySaPreset={(p) => { setTargetActionName(p.name); setTargetLoop(p.loop); setTargetDuration(p.dur); setPrompt(p.prompt); }}
          videoFile={videoFile}
          onChangeVideoFile={(f) => { setVideoFile(f); setVideoData(null); }}
          videoStart={videoStart}
          onChangeVideoStart={setVideoStart}
          videoEnd={videoEnd}
          onChangeVideoEnd={setVideoEnd}
          extractingVideo={extractingVideo}
          onExtractVideo={() => handleExtractVideo()}
          videoData={videoData}
          onZoomSheet={setZoomSheet}
          savedMotions={savedMotions}
          activeSpecName={activeSpec?.name}
          onLoadSavedMotion={loadSavedMotion}
          onDeleteSavedMotion={deleteSavedMotion}
        />

        <MotionStage
          mode={mode}
          videoData={videoData}
          leftView={leftView}
          target={target}
          activeSpec={activeSpec}
          compiledBytes={compiledBytes}
          baseAnim={baseAnim}
          showOverlay={showOverlay}
          onToggleOverlay={() => setShowOverlay((v) => !v)}
          timeSec={timeSec}
          onScrubTime={(sec) => { setPlaying(false); setTimeSec(sec); }}
          playing={playing}
          onTogglePlaying={() => setPlaying((p) => !p)}
          playSpeed={playSpeed}
          onChangePlaySpeed={setPlaySpeed}
          maxPlayDur={maxPlayDur}
          onLeftDuration={setLeftDur}
          onRightDuration={setRightDur}
          speedScale={speedScale}
          onChangeSpeedScale={setSpeedScale}
          ampScale={ampScale}
          onChangeAmpScale={setAmpScale}
          elasticity={elasticity}
          onChangeElasticity={setElasticity}
          lagScale={lagScale}
          onChangeLagScale={setLagScale}
          loopOverride={loopOverride}
          onToggleLoopOverride={() => setLoopOverride((v) => !v)}
          onZoomSheet={setZoomSheet}
        />

        <MotionInspector
          mode={mode}
          hasTarget={Boolean(target)}
          targetActionName={targetActionName}
          onChangeTargetActionName={setTargetActionName}
          targetDuration={targetDuration}
          onChangeTargetDuration={setTargetDuration}
          maxReviewRounds={maxReviewRounds}
          onChangeMaxReviewRounds={setMaxReviewRounds}
          targetLoop={targetLoop}
          onChangeTargetLoop={setTargetLoop}
          prompt={prompt}
          onChangePrompt={setPrompt}
          running={running}
          stageText={stageText}
          error={error}
          onCancel={() => abortRef.current?.abort()}
          onLocalPreview={handleLocalPreview}
          onGenerateWithAi={handleGenerateWithAi}
          qa={qa}
          canExport={Boolean(compiledBytes)}
          activeSpec={activeSpec}
          onExportZip={handleExportZip}
          reviews={reviews}
          onZoomSheet={setZoomSheet}
        />
      </div>

      {showSettings && config && (
        <SettingsDialog config={config} onClose={() => setShowSettings(false)} onSaved={(cfg) => { setConfig(cfg); setMaxReviewRounds(cfg.defaultMaxReviewRounds); }} />
      )}
      {showRigEditor && target && (
        <RigProfileDialog doc={target.doc} profile={target.rig} onSave={handleSaveRigProfile} onClose={() => setShowRigEditor(false)} />
      )}
      {zoomSheet && (
        <div className="ms-modal-backdrop" onClick={() => setZoomSheet(null)}>
          <img src={zoomSheet} alt="诊断图放大预览" className="ms-sheet-zoom" />
        </div>
      )}
    </div>
  );
}
