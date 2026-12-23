import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { zipSync, strToU8 } from 'fflate';
import {
  Bone,
  Clapperboard,
  Download,
  Film,
  LoaderCircle,
  Moon,
  Pause,
  Play,
  Repeat,
  Settings2,
  Shuffle,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { readSkel, writeSkel, type SkelDoc } from '../core/skel/codec.ts';
import { animationDuration, upsertAnimation } from '../core/skel/timeline.ts';
import { buildAutoRigProfile } from '../core/rig/profile.ts';
import type { RigProfile } from '../core/rig/types.ts';
import { extractMotionSpec, isLikelyLoopAnimation, summarizeAnimationForPrompt } from '../core/motion-spec/extract.ts';
import { applyMotionPatch } from '../core/motion-spec/patch.ts';
import {
  MOTION_PATCH_JSON_SCHEMA,
  MOTION_SPEC_JSON_SCHEMA,
  REVIEW_REPORT_JSON_SCHEMA,
  sanitizeMotionName,
  validateMotionPatchPayload,
  validateMotionSpecPayload,
  validateReviewReportPayload,
} from '../core/motion-spec/schema.ts';
import type { MotionSpec, ReviewReport } from '../core/motion-spec/types.ts';
import { compileMotionSpec } from '../core/compiler/compile.ts';
import { retargetMotion } from '../core/retarget/retarget.ts';
import { runSaGameReadyGate, type QaReport } from '../core/qa/gate.ts';
import {
  buildRetargetPrompt,
  buildTextToMotionPrompt,
  buildVariantPrompt,
  buildVideoToMotionPrompt,
  buildVisualReviewPrompt,
  SYSTEM_MOTION_DESIGNER,
} from '../core/ai/prompts.ts';
import { studioApi, type SavedMotionRecord, type StudioConfig, type TemplateSummary } from './api';
import { renderDiagnosticContactSheet } from './spine/contactSheet';
import { extractVideoFrames, type VideoExtractResult } from './video/extractor';
import { SpineViewport } from './components/SpineViewport';
import { SettingsDialog } from './components/SettingsDialog';
import { RigProfileDialog } from './components/RigProfileDialog';

type LoadedTemplate = {
  summary: TemplateSummary;
  skelBytes: Uint8Array;
  atlasText: string;
  pages: Record<string, Blob>;
  doc: SkelDoc;
  rig: RigProfile;
};

type Mode = MotionSpec['sourceMode'];

const MODE_META: Array<{ id: Mode; label: string; icon: typeof Wand2 }> = [
  { id: 'variant', label: '动作变体', icon: Wand2 },
  { id: 'retarget', label: '跨模板迁移', icon: Shuffle },
  { id: 'text', label: '文生新动作', icon: Sparkles },
  { id: 'video', label: '视频转动作', icon: Film },
];

const VARIANT_PRESETS = [
  '蓄力拉长、挥拂尘更狠、加 2 帧打击顿帧、收招更干脆',
  '轻快凌厉版：整体加速 15%，挥动弧度更大，尾毛飘逸',
  '稳重宗师版：呼吸起伏更沉稳，发力和衣摆滞后感更强',
];

const SA_ACTION_PRESETS = [
  { name: 'idle2', loop: true, dur: 1.5, prompt: '警戒待机：呼吸更有节奏，重心微沉，拂尘随微风轻摆，头微抬看向右侧敌人' },
  { name: 'attack2', loop: false, dur: 1.15, prompt: '横扫拂尘重击：明显后撤蓄力，向前倾身大力甩出拂尘，极值短暂停顿后干脆收招回站姿' },
  { name: 'skill2', loop: false, dur: 1.6, prompt: '施法唤雷：抬手聚气身体微浮后仰，双手前推释放法术波，衣袖与拂尘强烈后扬后回落' },
  { name: 'hit2', loop: false, dur: 0.55, prompt: '重受击后仰：瞬间猛烈后仰，胸腔压缩，拂尘甩飞后缓慢稳住重心' },
];

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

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
  const [reviews, setReviews] = useState<Array<{ round: number; report: ReviewReport; sheetDataUrl?: string }>>([]);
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

  const loadTemplateFull = useCallback(async (summary: TemplateSummary): Promise<LoadedTemplate> => {
    const assets = await studioApi.fetchTemplateAssets(summary);
    const doc = readSkel(assets.skelBytes);
    const saved = await studioApi.getRigProfile(summary.id);
    const rig = saved.profile ?? buildAutoRigProfile(doc, summary.id);
    return { summary, ...assets, doc, rig };
  }, []);

  const refreshTemplates = useCallback(async (selectId?: string) => {
    const [{ templates: list }, cfg] = await Promise.all([studioApi.listTemplates(), studioApi.getConfig()]);
    setTemplates(list);
    setConfig(cfg);
    setMaxReviewRounds(cfg.defaultMaxReviewRounds);
    const chosen = list.find((t) => t.id === selectId) ?? list.find((t) => t.id === '205张让') ?? list[0];
    if (chosen) {
      const loaded = await loadTemplateFull(chosen);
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
        const srcLoaded = await loadTemplateFull(alt);
        setSourceTpl(srcLoaded);
        setSourceAnim(srcLoaded.doc.animations.find((a) => a.name === 'attack')?.name ?? srcLoaded.doc.animations[0]?.name ?? '');
      }
    }
  }, [loadTemplateFull]);

  useEffect(() => {
    refreshTemplates().catch((err) => setError(`初始化失败：${err instanceof Error ? err.message : String(err)}`));
  }, [refreshTemplates]);

  const selectTargetTemplate = async (id: string) => {
    const tpl = templates.find((t) => t.id === id);
    if (!tpl) return;
    setError('');
    try {
      const loaded = await loadTemplateFull(tpl);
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
      const loaded = await loadTemplateFull(tpl);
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
  const compileAndEvaluate = useCallback((
    tpl: LoadedTemplate,
    spec: MotionSpec,
    tune: { speed: number; amp: number; elasticity: number; lag: number; loop: boolean },
  ) => {
    const anim = compileMotionSpec(tpl.doc, tpl.rig, spec, {
      speedScale: tune.speed,
      amplitudeScale: tune.amp,
      loopOverride: tune.loop,
      physics: { elasticity: tune.elasticity, lagScale: tune.lag },
    });
    const outDoc = structuredClone(tpl.doc);
    upsertAnimation(outDoc, anim, true);
    const bytes = writeSkel(outDoc);
    const report = runSaGameReadyGate(tpl.doc, tpl.rig, anim, { loop: tune.loop, lockRoot: spec.lockRoot });
    return { anim, bytes, report };
  }, []);

  useEffect(() => {
    if (!target || !activeSpec) return;
    try {
      const { bytes, report } = compileAndEvaluate(target, activeSpec, {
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
  }, [target, activeSpec, speedScale, ampScale, elasticity, lagScale, loopOverride, compileAndEvaluate]);

  const handleLocalPreview = () => {
    if (!target) return;
    setError('');
    try {
      let spec: MotionSpec;
      const safeName = sanitizeMotionName(targetActionName, 'local_preview');
      if (mode === 'retarget' && sourceTpl) {
        spec = retargetMotion(sourceTpl.doc, sourceTpl.rig, sourceAnim, target.rig, {
          targetName: safeName,
          mirrorX: mirrorRetarget,
        });
      } else {
        spec = extractMotionSpec(target.doc, target.rig, baseAnim, { targetName: safeName, forVariant: true });
      }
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
    const safeName = sanitizeMotionName(targetActionName, `ai_${mode}`);

    try {
      let workingSpec: MotionSpec;
      let compareOpts: Parameters<typeof renderDiagnosticContactSheet>[0] extends infer T ? Partial<T> : never = {};

      // Step 1: Build initial draft spec via gpt-6.3-astra (multi-image Responses).
      if (mode === 'variant') {
        setStageText('渲染原动作诊断拼图…');
        const baseSpec = extractMotionSpec(target.doc, target.rig, baseAnim, { targetName: safeName, forVariant: true });
        const baseSheet = await renderDiagnosticContactSheet({
          skelBytes: target.skelBytes,
          atlasText: target.atlasText,
          pages: target.pages,
          animationName: baseAnim,
          rig: target.rig,
          frameCount: 6,
          title: `原版 ${baseAnim}`,
        });
        const baseSummary = summarizeAnimationForPrompt(target.doc, target.rig, baseAnim);
        setStageText('调用 gpt-6.3-astra 生成动作变体方案…');
        const aiRes = await studioApi.callResponses({
          instructions: SYSTEM_MOTION_DESIGNER,
          prompt: buildVariantPrompt({
            rig: target.rig,
            baseAnimName: baseAnim,
            baseSummary,
            userPrompt: prompt,
            duration: baseSpec.duration,
            loop: targetLoop,
          }),
          images: [{ dataUrl: baseSheet, detail: 'high' }],
          schemaName: 'motion_patch_variant',
          jsonSchema: MOTION_PATCH_JSON_SCHEMA,
        }, ctrl.signal);
        const patch = validateMotionPatchPayload(aiRes.parsed, 10);
        workingSpec = applyMotionPatch({ ...baseSpec, loop: targetLoop }, patch);
        compareOpts = {
          compareLabel: `原版 ${baseAnim}`,
          compareSkel: {
            skelBytes: target.skelBytes,
            atlasText: target.atlasText,
            pages: target.pages,
            animationName: baseAnim,
            rig: target.rig,
          },
        };
      } else if (mode === 'retarget' && sourceTpl) {
        setStageText('归一化源动作骨骼并渲染对比图…');
        const initial = retargetMotion(sourceTpl.doc, sourceTpl.rig, sourceAnim, target.rig, {
          targetName: safeName,
          mirrorX: mirrorRetarget,
        });
        const firstCompiled = compileAndEvaluate(target, initial, { speed: 1, amp: 1, elasticity: 1, lag: 1, loop: initial.loop });
        const cmpSheet = await renderDiagnosticContactSheet({
          skelBytes: firstCompiled.bytes,
          atlasText: target.atlasText,
          pages: target.pages,
          animationName: initial.name,
          rig: target.rig,
          frameCount: 6,
          title: `初迁 ${initial.name}`,
          compareLabel: `源 ${sourceTpl.summary.id}·${sourceAnim}`,
          compareSkel: {
            skelBytes: sourceTpl.skelBytes,
            atlasText: sourceTpl.atlasText,
            pages: sourceTpl.pages,
            animationName: sourceAnim,
            rig: sourceTpl.rig,
          },
        });
        setStageText('调用 gpt-6.3-astra 适配武器握姿与节奏…');
        const aiRes = await studioApi.callResponses({
          instructions: SYSTEM_MOTION_DESIGNER,
          prompt: buildRetargetPrompt({
            sourceTemplateId: sourceTpl.summary.id,
            sourceAnimName: sourceAnim,
            targetRig: target.rig,
            retargetedSpec: initial,
            userPrompt: prompt,
          }),
          images: [{ dataUrl: cmpSheet, detail: 'high' }],
          schemaName: 'motion_patch_retarget',
          jsonSchema: MOTION_PATCH_JSON_SCHEMA,
        }, ctrl.signal);
        const patch = validateMotionPatchPayload(aiRes.parsed, 10);
        workingSpec = applyMotionPatch(initial, patch);
        compareOpts = {
          compareLabel: `源 ${sourceTpl.summary.id}·${sourceAnim}`,
          compareSkel: {
            skelBytes: sourceTpl.skelBytes,
            atlasText: sourceTpl.atlasText,
            pages: sourceTpl.pages,
            animationName: sourceAnim,
            rig: sourceTpl.rig,
          },
        };
      } else if (mode === 'text') {
        setStageText('渲染待机参考图并调用 gpt-6.3-astra 编排全新动作…');
        const idleName = target.doc.animations.find((a) => a.name === 'idle')?.name ?? target.doc.animations[0]?.name ?? 'idle';
        const idleSheet = await renderDiagnosticContactSheet({
          skelBytes: target.skelBytes,
          atlasText: target.atlasText,
          pages: target.pages,
          animationName: idleName,
          rig: target.rig,
          frameCount: 4,
          title: `参考站姿 ${idleName}`,
        });
        const aiRes = await studioApi.callResponses({
          instructions: SYSTEM_MOTION_DESIGNER,
          prompt: buildTextToMotionPrompt({
            rig: target.rig,
            actionName: safeName,
            loop: targetLoop,
            targetDuration,
            idleSummary: summarizeAnimationForPrompt(target.doc, target.rig, idleName, 5),
            userPrompt: prompt,
          }),
          images: [{ dataUrl: idleSheet, detail: 'high' }],
          schemaName: 'motion_spec_text',
          jsonSchema: MOTION_SPEC_JSON_SCHEMA,
        }, ctrl.signal);
        workingSpec = validateMotionSpecPayload(aiRes.parsed, 'text', safeName);
        workingSpec.name = safeName;
        workingSpec.loop = targetLoop;
      } else {
        setStageText('调用 gpt-6.3-astra 分析参考视频帧并生成 Spine 动作…');
        const idleName = target.doc.animations.find((a) => a.name === 'idle')?.name ?? target.doc.animations[0]?.name ?? 'idle';
        const idleSheet = await renderDiagnosticContactSheet({
          skelBytes: target.skelBytes,
          atlasText: target.atlasText,
          pages: target.pages,
          animationName: idleName,
          rig: target.rig,
          frameCount: 4,
          title: `目标角色 ${target.summary.id}`,
        });
        const aiRes = await studioApi.callResponses({
          instructions: SYSTEM_MOTION_DESIGNER,
          prompt: buildVideoToMotionPrompt({
            rig: target.rig,
            actionName: safeName,
            loop: targetLoop,
            clipDuration: videoData!.clipDuration,
            frameCount: videoData!.frames.length,
            userPrompt: prompt,
            idleSummary: summarizeAnimationForPrompt(target.doc, target.rig, idleName, 5),
          }),
          images: [
            { dataUrl: videoData!.contactSheetDataUrl, detail: 'high' },
            { dataUrl: idleSheet, detail: 'low' },
          ],
          schemaName: 'motion_spec_video',
          jsonSchema: MOTION_SPEC_JSON_SCHEMA,
        }, ctrl.signal);
        workingSpec = validateMotionSpecPayload(aiRes.parsed, 'video', safeName);
        workingSpec.name = safeName;
        workingSpec.loop = targetLoop;
        compareOpts = {
          compareLabel: videoFile?.name || '参考视频',
          compareVideoFrames: videoData!.frames,
        };
      }

      // Reset post-tuning sliders for clean baseline inspection.
      setSpeedScale(1);
      setAmpScale(1);
      setElasticity(1);
      setLagScale(1);
      setLoopOverride(workingSpec.loop);
      setActiveSpec(workingSpec);

      let latestCompile = compileAndEvaluate(target, workingSpec, { speed: 1, amp: 1, elasticity: 1, lag: 1, loop: workingSpec.loop });
      setCompiledBytes(latestCompile.bytes);
      setQa(latestCompile.report);

      // Step 2: Multimodal visual self-review loop (0..maxReviewRounds).
      const collectedReviews: Array<{ round: number; report: ReviewReport; sheetDataUrl?: string }> = [];
      for (let round = 1; round <= maxReviewRounds; round += 1) {
        if (ctrl.signal.aborted) break;
        setStageText(`渲染第 ${round}/${maxReviewRounds} 轮双层诊断拼图…`);
        const sheet = await renderDiagnosticContactSheet({
          skelBytes: latestCompile.bytes,
          atlasText: target.atlasText,
          pages: target.pages,
          animationName: workingSpec.name,
          rig: target.rig,
          frameCount: 6,
          title: `${workingSpec.name} (r${round})`,
          ...compareOpts,
        });
        setStageText(`gpt-6.3-astra 视觉审片第 ${round}/${maxReviewRounds} 轮…`);
        const revRes = await studioApi.callResponses({
          instructions: SYSTEM_MOTION_DESIGNER,
          prompt: buildVisualReviewPrompt({
            round,
            maxRounds: maxReviewRounds,
            mode,
            spec: workingSpec,
            qa: latestCompile.report,
            userPrompt: prompt,
          }),
          images: [{ dataUrl: sheet, detail: 'high' }],
          schemaName: 'motion_review_report',
          jsonSchema: REVIEW_REPORT_JSON_SCHEMA,
        }, ctrl.signal);
        const report = validateReviewReportPayload(revRes.parsed, 10);
        collectedReviews.push({ round, report, sheetDataUrl: sheet });
        setReviews([...collectedReviews]);

        if ((report.gameReady && latestCompile.report.passed && report.overallScore >= 86) || !report.patch) {
          break;
        }
        workingSpec = applyMotionPatch(workingSpec, report.patch);
        setActiveSpec(workingSpec);
        latestCompile = compileAndEvaluate(target, workingSpec, { speed: 1, amp: 1, elasticity: 1, lag: 1, loop: workingSpec.loop });
        setCompiledBytes(latestCompile.bytes);
        setQa(latestCompile.report);
      }

      // Persist motion record into isolated %LOCALAPPDATA%\SPINE\motion-studio-v1\motions\.
      const saved = await studioApi.saveMotion(target.summary.id, {
        id: `${workingSpec.name}_${Date.now()}`,
        templateId: target.summary.id,
        mode,
        prompt,
        spec: workingSpec,
        qa: latestCompile.report,
        reviews: collectedReviews.map((r) => ({ round: r.round, report: r.report })),
      });
      setSavedMotions((prev) => [saved.motion, ...prev]);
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
      const list = [...files];
      const skelFile = list.find((f) => /\.skel(?:\.bytes)?$/iu.test(f.name));
      const atlasFile = list.find((f) => /\.atlas(?:\.txt)?$/iu.test(f.name));
      const imgFiles = list.filter((f) => /\.(?:png|jpg|jpeg)$/iu.test(f.name));
      if (!skelFile || !atlasFile || !imgFiles.length) {
        throw new Error('请同时选择 .skel/.skel.bytes、.atlas/.atlas.txt 和对应的 .png 贴图文件');
      }
      const id = sanitizeMotionName(skelFile.name.replace(/\.skel(?:\.bytes)?$/iu, ''), `tpl_${Date.now()}`);
      const skelBytes = new Uint8Array(await skelFile.arrayBuffer());
      const atlasText = await atlasFile.text();
      const pages = await Promise.all(imgFiles.map(async (f) => ({
        name: f.name,
        base64: bytesToBase64(new Uint8Array(await f.arrayBuffer())),
      })));
      const res = await studioApi.uploadTemplate({
        id,
        name: id,
        skelName: skelFile.name,
        atlasName: atlasFile.name,
        skelBase64: bytesToBase64(skelBytes),
        atlasText,
        pages,
      });
      await refreshTemplates(res.template.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportZip = async () => {
    if (!target || !compiledBytes || !activeSpec) return;
    const files: Record<string, Uint8Array> = {};
    files[`export/${target.summary.skelFile}`] = compiledBytes;
    files[`export/${target.summary.atlasFile}`] = strToU8(target.atlasText);
    for (const [pageName, blob] of Object.entries(target.pages)) {
      files[`export/${pageName}`] = new Uint8Array(await blob.arrayBuffer());
    }
    files[`spine-project/${target.summary.skelFile.replace(/\.bytes$/iu, '')}`] = compiledBytes;
    files['motion-spec.json'] = strToU8(JSON.stringify(activeSpec, null, 2));
    if (qa) files['qa-report.json'] = strToU8(JSON.stringify(qa, null, 2));
    files['使用说明.txt'] = strToU8([
      `AI Spine 动作工坊导出包`,
      `模板：${target.summary.id}`,
      `新增动作：${activeSpec.name}（原动作全部保留未被覆盖）`,
      `Spine 版本：${target.doc.version} / 30fps`,
      `SA 体检：${qa ? (qa.passed ? `通过（${qa.score}/100）` : `存在错误（${qa.score}/100）`) : '未执行'}`,
      `说明：export/ 目录为 Unity/SA 运行时三件套，请人工复核后再合入工程。`,
    ].join('\n'));
    const zipBytes = zipSync(files, { level: 5 });
    const blob = new Blob([zipBytes as BlobPart], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${target.summary.id}_${activeSpec.name}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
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

  // Single shared playback clock keeps both viewports and the timeline slider in lockstep.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.08, (now - last) / 1000);
      last = now;
      setTimeSec((prev) => {
        const next = prev + dt * playSpeed;
        if (loopOverride) return maxPlayDur > 0.05 ? next % maxPlayDur : 0;
        if (next >= maxPlayDur) return 0; // Restart cleanly so non-loop actions stay inspectable while playing.
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, playSpeed, loopOverride, maxPlayDur]);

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
        {/* LEFT PANEL */}
        <aside className="ms-panel">
          <div className="ms-sec">
            <div className="ms-sec-title"><span>创作模式</span></div>
            <div className="ms-modes">
              {MODE_META.map(({ id, label, icon: Icon }) => (
                <button key={id} type="button" className={`ms-mode-btn ${mode === id ? 'active' : ''}`} onClick={() => setMode(id)}>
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
              <input ref={uploadInputRef} type="file" multiple accept=".skel,.bytes,.atlas,.txt,.png,.jpg,.jpeg" hidden onChange={(e) => handleUploadCustomTemplate(e.target.files)} />
            </div>
            <select value={target?.summary.id ?? ''} onChange={(e) => selectTargetTemplate(e.target.value)}>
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
                  <button key={a.name} type="button" className={`ms-list-item ${baseAnim === a.name ? 'active' : ''}`} onClick={() => setBaseAnim(a.name ?? '')}>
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
              <select value={sourceTpl?.summary.id ?? ''} onChange={(e) => selectSourceTemplate(e.target.value)}>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.id}</option>)}
              </select>
              {sourceTpl && (
                <select value={sourceAnim} onChange={(e) => setSourceAnim(e.target.value)}>
                  {sourceTpl.doc.animations.map((a) => (
                    <option key={a.name} value={a.name ?? ''}>{a.name}（{animationDuration(a).toFixed(2)}s）</option>
                  ))}
                </select>
              )}
              <label style={{ flexDirection: 'row', alignItems: 'center', gap: 6, color: 'var(--text)' }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={mirrorRetarget} onChange={(e) => setMirrorRetarget(e.target.checked)} />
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
                    onClick={() => { setTargetActionName(p.name); setTargetLoop(p.loop); setTargetDuration(p.dur); setPrompt(p.prompt); }}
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
                <input type="file" accept="video/mp4,video/webm,video/quicktime" onChange={(e) => { const f = e.target.files?.[0] ?? null; setVideoFile(f); setVideoData(null); }} />
                <div className="ms-row">
                  <label style={{ flex: 1 }}>起(s)<input type="number" step={0.1} min={0} value={videoStart} onChange={(e) => setVideoStart(Number(e.target.value))} /></label>
                  <label style={{ flex: 1 }}>止(s)<input type="number" step={0.1} min={0.2} value={videoEnd} onChange={(e) => setVideoEnd(Number(e.target.value))} /></label>
                </div>
                <button type="button" className="ms-btn" disabled={!videoFile || extractingVideo} onClick={() => handleExtractVideo()}>
                  {extractingVideo ? <LoaderCircle size={14} className="spin" /> : <Clapperboard size={14} />}
                  抽取关键帧拼图
                </button>
                {videoData && (
                  <img src={videoData.contactSheetDataUrl} alt="参考视频抽帧" className="ms-sheet-thumb" onClick={() => setZoomSheet(videoData.contactSheetDataUrl)} />
                )}
              </div>
            </div>
          )}

          <div className="ms-sec" style={{ marginTop: 'auto' }}>
            <div className="ms-sec-title"><span>已保存的 AI 动作（{savedMotions.length}）</span></div>
            <div className="ms-list">
              {savedMotions.map((m) => (
                <div key={m.id} className={`ms-list-item ${activeSpec?.name === m.spec.name ? 'active' : ''}`} onClick={() => loadSavedMotion(m)}>
                  <div style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {m.spec.name}
                    <div className="ms-muted small">{m.mode} · 体检 {m.qa.score}</div>
                  </div>
                  <button type="button" className="ms-icon-btn" onClick={(e) => { e.stopPropagation(); deleteSavedMotion(m); }} title="删除">
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
              {!savedMotions.length && <p className="ms-muted small">暂无记录，先生成一条试试。</p>}
            </div>
          </div>
        </aside>

        {/* CENTER VIEWPORTS */}
        <main className="ms-center">
          <div className="ms-viewports">
            {mode === 'video' && videoData ? (
              <div className="ms-viewport">
                <div className="ms-viewport-head">
                  <span>参考视频关键帧</span>
                  <span className="ms-badge-muted">{videoData.clipDuration.toFixed(2)}s / {videoData.frames.length} 帧</span>
                </div>
                <div className="ms-canvas-wrap" style={{ display: 'grid', placeItems: 'center', padding: 10 }}>
                  <img src={videoData.contactSheetDataUrl} alt="参考视频" style={{ maxWidth: '100%', maxHeight: '100%', borderRadius: 6, cursor: 'zoom-in' }} onClick={() => setZoomSheet(videoData.contactSheetDataUrl)} />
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
                onDuration={setLeftDur}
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
              onDuration={setRightDur}
            />
          </div>

          <div className="ms-controls-bar">
            <button type="button" className="ms-btn" onClick={() => setPlaying((p) => !p)}>
              {playing ? <Pause size={14} /> : <Play size={14} />}
              {playing ? '暂停' : '播放'}
            </button>
            <input type="range" min={0} max={maxPlayDur} step={0.01} value={Math.min(timeSec, maxPlayDur)} onChange={(e) => { setPlaying(false); setTimeSec(Number(e.target.value)); }} style={{ flex: 1 }} />
            <span className="ms-badge-muted">{timeSec.toFixed(2)}s</span>
            <select style={{ width: 80 }} value={playSpeed} onChange={(e) => setPlaySpeed(Number(e.target.value))}>
              <option value={0.25}>0.25x</option>
              <option value={0.5}>0.5x</option>
              <option value={1}>1.0x</option>
              <option value={1.5}>1.5x</option>
            </select>
            <button type="button" className={`ms-btn ${showOverlay ? 'primary' : 'ghost'}`} onClick={() => setShowOverlay((v) => !v)}>
              骨骼/挂点线
            </button>
          </div>

          {/* Zero-API-cost live tuning sliders */}
          <div className="ms-tune-card">
            <label className="ms-tune-item">
              <span>速度 <strong>{speedScale.toFixed(2)}x</strong></span>
              <input type="range" min={0.5} max={1.8} step={0.05} value={speedScale} onChange={(e) => setSpeedScale(Number(e.target.value))} disabled={!activeSpec} />
            </label>
            <label className="ms-tune-item">
              <span>幅度 <strong>{ampScale.toFixed(2)}x</strong></span>
              <input type="range" min={0.4} max={1.8} step={0.05} value={ampScale} onChange={(e) => setAmpScale(Number(e.target.value))} disabled={!activeSpec} />
            </label>
            <label className="ms-tune-item">
              <span>飘带/拂尘弹性 <strong>{elasticity.toFixed(2)}</strong></span>
              <input type="range" min={0} max={2} step={0.05} value={elasticity} onChange={(e) => setElasticity(Number(e.target.value))} disabled={!activeSpec} />
            </label>
            <label className="ms-tune-item">
              <span>物理滞后 <strong>{lagScale.toFixed(2)}</strong></span>
              <input type="range" min={0} max={2} step={0.05} value={lagScale} onChange={(e) => setLagScale(Number(e.target.value))} disabled={!activeSpec} />
            </label>
            <label className="ms-tune-item" style={{ justifyContent: 'center' }}>
              <span><Repeat size={12} style={{ verticalAlign: 'middle' }} /> 循环首尾闭合</span>
              <button type="button" className={`ms-btn ${loopOverride ? 'primary' : 'ghost'}`} disabled={!activeSpec} onClick={() => setLoopOverride((v) => !v)}>
                {loopOverride ? '循环：开' : '单次：关'}
              </button>
            </label>
          </div>
        </main>

        {/* RIGHT PANEL */}
        <aside className="ms-panel right">
          <div className="ms-sec">
            <div className="ms-sec-title"><span>生成参数</span></div>
            <div className="ms-row">
              <label style={{ flex: 1 }}>
                新动作名（独立追加）
                <input value={targetActionName} onChange={(e) => setTargetActionName(e.target.value)} />
              </label>
              {(mode === 'text' || mode === 'video') && (
                <label style={{ width: 82 }}>
                  时长(s)
                  <input type="number" step={0.1} min={0.3} max={6} value={targetDuration} onChange={(e) => setTargetDuration(Number(e.target.value))} />
                </label>
              )}
            </div>
            <div className="ms-row">
              <label style={{ flex: 1 }}>
                视觉自审轮数（预估 {1 + maxReviewRounds} 次请求）
                <select value={maxReviewRounds} onChange={(e) => setMaxReviewRounds(Number(e.target.value))}>
                  <option value={0}>0 轮（仅 1 次）</option>
                  <option value={1}>1 轮（共 2 次）</option>
                  <option value={2}>2 轮（共 3 次，推荐）</option>
                  <option value={3}>3 轮（共 4 次）</option>
                  <option value={4}>4 轮（共 5 次）</option>
                </select>
              </label>
              <label style={{ width: 78 }}>
                循环
                <select value={targetLoop ? '1' : '0'} onChange={(e) => setTargetLoop(e.target.value === '1')}>
                  <option value="0">单次</option>
                  <option value="1">循环</option>
                </select>
              </label>
            </div>
            <label>
              动作导演指令
              <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="描述希望的蓄力、爆发、武器弧线、情绪和收招…" />
            </label>
            {mode === 'variant' && (
              <div className="ms-chips">
                {VARIANT_PRESETS.map((p, i) => (
                  <button key={i} type="button" className="ms-chip" onClick={() => setPrompt(p)}>预设 {i + 1}</button>
                ))}
              </div>
            )}
          </div>

          <div className="ms-row">
            {running ? (
              <button type="button" className="ms-btn danger" style={{ flex: 1 }} onClick={() => abortRef.current?.abort()}>
                <Square size={14} />取消（{stageText || '进行中'}）
              </button>
            ) : (
              <>
                <button type="button" className="ms-btn ghost" onClick={handleLocalPreview} disabled={!target} title="不调 AI，立即体验本地物理与迁移编译">
                  本地试算
                </button>
                <button type="button" className="ms-btn primary" style={{ flex: 1 }} onClick={handleGenerateWithAi} disabled={!target}>
                  <Sparkles size={14} />AI 生成并自审
                </button>
              </>
            )}
          </div>

          {running && (
            <div className="ms-probe ok">
              <LoaderCircle size={15} className="spin" />
              <div>{stageText || '正在执行多模态闭环…'}</div>
            </div>
          )}

          {error && <div className="ms-error-box">{error}</div>}

          {/* SA Game-Ready QA Report */}
          {qa && (
            <div className="ms-qa-box">
              <div className="ms-qa-score">
                <span>SA 游戏可用性体检</span>
                <span className={qa.passed ? 'ms-pill-ok' : 'ms-pill-err'}>
                  {qa.passed ? `通过 ${qa.score}` : `需修复 ${qa.score}`}/100
                </span>
              </div>
              <div className="ms-muted small">
                {qa.duration.toFixed(2)}s · {qa.frameCount} 帧(30fps) · 挂点 {qa.metrics.anchorPresentCount}/{qa.metrics.anchorExpectedCount} · Events {qa.metrics.eventCount} · 体积 {(qa.roundTripBytes / 1024).toFixed(1)}KB
              </div>
              {qa.findings.map((f, i) => (
                <div key={i} className={`ms-finding ${f.severity}`}>[{f.code}] {f.message}</div>
              ))}
              {!qa.findings.length && <div className="ms-pill-ok">✓ 全部 SA 硬规则检查通过（3.8.75 / 30fps / 无脏 Event / 挂点已同步）</div>}
            </div>
          )}

          {/* Export */}
          <button type="button" className="ms-btn primary" disabled={!compiledBytes || !activeSpec} onClick={handleExportZip}>
            <Download size={14} />导出 Spine ZIP（保留原动作 + {activeSpec?.name || '新动作'}）
          </button>

          {/* AI Review Iterations */}
          {reviews.length > 0 && (
            <div className="ms-sec">
              <div className="ms-sec-title"><span>视觉自审记录</span></div>
              {reviews.map((r) => (
                <div key={r.round} className="ms-review-card">
                  <div className="ms-qa-score">
                    <span>第 {r.round} 轮审片</span>
                    <span className={r.report.gameReady ? 'ms-pill-ok' : 'ms-pill-warn'}>
                      {r.report.overallScore}/100 {r.report.gameReady ? '· 可进游戏' : '· 已修补'}
                    </span>
                  </div>
                  <div className="ms-muted small">{r.report.summary}</div>
                  {r.sheetDataUrl && (
                    <img src={r.sheetDataUrl} alt={`第${r.round}轮诊断图`} className="ms-sheet-thumb" onClick={() => setZoomSheet(r.sheetDataUrl!)} />
                  )}
                  {r.report.issues.slice(0, 4).map((iss, idx) => (
                    <div key={idx} className={`ms-finding ${iss.severity}`}>
                      @{iss.time.toFixed(2)}s [{iss.role}] {iss.description}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </aside>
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
