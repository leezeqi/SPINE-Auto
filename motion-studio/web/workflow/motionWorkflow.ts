import { Film, Shuffle, Sparkles, Wand2 } from 'lucide-react';
import { writeSkel } from '../../core/skel/codec.ts';
import { upsertAnimation } from '../../core/skel/timeline.ts';
import { extractMotionSpec, summarizeAnimationForPrompt } from '../../core/motion-spec/extract.ts';
import { applyMotionPatch } from '../../core/motion-spec/patch.ts';
import {
  MOTION_PATCH_JSON_SCHEMA,
  MOTION_SPEC_JSON_SCHEMA,
  REVIEW_REPORT_JSON_SCHEMA,
  sanitizeMotionName,
  validateMotionPatchPayload,
  validateMotionSpecPayload,
  validateReviewReportPayload,
} from '../../core/motion-spec/schema.ts';
import type { MotionSpec, ReviewReport } from '../../core/motion-spec/types.ts';
import { compileMotionSpec } from '../../core/compiler/compile.ts';
import { retargetMotion } from '../../core/retarget/retarget.ts';
import { runSaGameReadyGate, type QaReport } from '../../core/qa/gate.ts';
import {
  buildRetargetPrompt,
  buildTextToMotionPrompt,
  buildVariantPrompt,
  buildVideoToMotionPrompt,
  buildVisualReviewPrompt,
  SYSTEM_MOTION_DESIGNER,
} from '../../core/ai/prompts.ts';
import { studioApi, type SavedMotionRecord } from '../api';
import { renderDiagnosticContactSheet } from '../spine/contactSheet';
import type { VideoExtractResult } from '../video/extractor';
import type { LoadedTemplate } from './templateTransfer';

export type Mode = MotionSpec['sourceMode'];

export type ReviewEntry = {
  round: number;
  report: ReviewReport;
  sheetDataUrl?: string;
};

export type TuneParams = {
  speed: number;
  amp: number;
  elasticity: number;
  lag: number;
  loop: boolean;
};

export const MODE_META: Array<{ id: Mode; label: string; icon: typeof Wand2 }> = [
  { id: 'variant', label: '动作变体', icon: Wand2 },
  { id: 'retarget', label: '跨模板迁移', icon: Shuffle },
  { id: 'text', label: '文生新动作', icon: Sparkles },
  { id: 'video', label: '视频转动作', icon: Film },
];

export const VARIANT_PRESETS = [
  '蓄力拉长、挥拂尘更狠、加 2 帧打击顿帧、收招更干脆',
  '轻快凌厉版：整体加速 15%，挥动弧度更大，尾毛飘逸',
  '稳重宗师版：呼吸起伏更沉稳，发力和衣摆滞后感更强',
];

export const SA_ACTION_PRESETS = [
  { name: 'idle2', loop: true, dur: 1.5, prompt: '警戒待机：呼吸更有节奏，重心微沉，拂尘随微风轻摆，头微抬看向右侧敌人' },
  { name: 'attack2', loop: false, dur: 1.15, prompt: '横扫拂尘重击：明显后撤蓄力，向前倾身大力甩出拂尘，极值短暂停顿后干脆收招回站姿' },
  { name: 'skill2', loop: false, dur: 1.6, prompt: '施法唤雷：抬手聚气身体微浮后仰，双手前推释放法术波，衣袖与拂尘强烈后扬后回落' },
  { name: 'hit2', loop: false, dur: 0.55, prompt: '重受击后仰：瞬间猛烈后仰，胸腔压缩，拂尘甩飞后缓慢稳住重心' },
];

export function compileAndEvaluateMotion(
  tpl: LoadedTemplate,
  spec: MotionSpec,
  tune: TuneParams,
) {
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
}

export function buildLocalPreviewSpec({
  target,
  sourceTpl,
  mode,
  baseAnim,
  sourceAnim,
  targetActionName,
  mirrorRetarget,
}: {
  target: LoadedTemplate;
  sourceTpl: LoadedTemplate | null;
  mode: Mode;
  baseAnim: string;
  sourceAnim: string;
  targetActionName: string;
  mirrorRetarget: boolean;
}): MotionSpec {
  const safeName = sanitizeMotionName(targetActionName, 'local_preview');
  if (mode === 'retarget' && sourceTpl) {
    return retargetMotion(sourceTpl.doc, sourceTpl.rig, sourceAnim, target.rig, {
      targetName: safeName,
      mirrorX: mirrorRetarget,
    });
  }
  return extractMotionSpec(target.doc, target.rig, baseAnim, { targetName: safeName, forVariant: true });
}

export async function runAiMotionGeneration({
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
  videoFileName,
  signal,
  onStage,
  onDraftReady,
  onReviewUpdate,
}: {
  mode: Mode;
  target: LoadedTemplate;
  sourceTpl: LoadedTemplate | null;
  baseAnim: string;
  sourceAnim: string;
  mirrorRetarget: boolean;
  targetActionName: string;
  targetLoop: boolean;
  targetDuration: number;
  maxReviewRounds: number;
  prompt: string;
  videoData: VideoExtractResult | null;
  videoFileName?: string;
  signal: AbortSignal;
  onStage: (text: string) => void;
  onDraftReady: (spec: MotionSpec, compiledBytes: Uint8Array, qa: QaReport) => void;
  onReviewUpdate: (reviews: ReviewEntry[]) => void;
}): Promise<SavedMotionRecord> {
  const safeName = sanitizeMotionName(targetActionName, `ai_${mode}`);
  let workingSpec: MotionSpec;
  let compareOpts: Partial<Parameters<typeof renderDiagnosticContactSheet>[0]> = {};

  if (mode === 'variant') {
    onStage('渲染原动作诊断拼图…');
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
    onStage('调用 gpt-6.3-astra 生成动作变体方案…');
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
    }, signal);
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
    onStage('归一化源动作骨骼并渲染对比图…');
    const initial = retargetMotion(sourceTpl.doc, sourceTpl.rig, sourceAnim, target.rig, {
      targetName: safeName,
      mirrorX: mirrorRetarget,
    });
    const firstCompiled = compileAndEvaluateMotion(target, initial, {
      speed: 1,
      amp: 1,
      elasticity: 1,
      lag: 1,
      loop: initial.loop,
    });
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
    onStage('调用 gpt-6.3-astra 适配武器握姿与节奏…');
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
    }, signal);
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
    onStage('渲染待机参考图并调用 gpt-6.3-astra 编排全新动作…');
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
    }, signal);
    workingSpec = validateMotionSpecPayload(aiRes.parsed, 'text', safeName);
    workingSpec.name = safeName;
    workingSpec.loop = targetLoop;
  } else {
    onStage('调用 gpt-6.3-astra 分析参考视频帧并生成 Spine 动作…');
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
    }, signal);
    workingSpec = validateMotionSpecPayload(aiRes.parsed, 'video', safeName);
    workingSpec.name = safeName;
    workingSpec.loop = targetLoop;
    compareOpts = {
      compareLabel: videoFileName || '参考视频',
      compareVideoFrames: videoData!.frames,
    };
  }

  let latestCompile = compileAndEvaluateMotion(target, workingSpec, {
    speed: 1,
    amp: 1,
    elasticity: 1,
    lag: 1,
    loop: workingSpec.loop,
  });
  onDraftReady(workingSpec, latestCompile.bytes, latestCompile.report);

  const collectedReviews: ReviewEntry[] = [];
  for (let round = 1; round <= maxReviewRounds; round += 1) {
    if (signal.aborted) break;
    onStage(`渲染第 ${round}/${maxReviewRounds} 轮双层诊断拼图…`);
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
    onStage(`gpt-6.3-astra 视觉审片第 ${round}/${maxReviewRounds} 轮…`);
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
    }, signal);
    const report = validateReviewReportPayload(revRes.parsed, 10);
    collectedReviews.push({ round, report, sheetDataUrl: sheet });
    onReviewUpdate([...collectedReviews]);

    if ((report.gameReady && latestCompile.report.passed && report.overallScore >= 86) || !report.patch) {
      break;
    }
    workingSpec = applyMotionPatch(workingSpec, report.patch);
    latestCompile = compileAndEvaluateMotion(target, workingSpec, {
      speed: 1,
      amp: 1,
      elasticity: 1,
      lag: 1,
      loop: workingSpec.loop,
    });
    onDraftReady(workingSpec, latestCompile.bytes, latestCompile.report);
  }

  const saved = await studioApi.saveMotion(target.summary.id, {
    id: `${workingSpec.name}_${Date.now()}`,
    templateId: target.summary.id,
    mode,
    prompt,
    spec: workingSpec,
    qa: latestCompile.report,
    reviews: collectedReviews.map((r) => ({ round: r.round, report: r.report })),
  });
  return saved.motion;
}
