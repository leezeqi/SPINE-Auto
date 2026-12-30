#!/usr/bin/env node
// Smoke tests for parallel reskin infrastructure (Plan A + Plan B):
// - RequestConcurrencyPool (bounds, dynamic resize, cancelQueued, 429 cooldown)
// - LocalComputeMutex (strict FIFO serialization)
// - BatchStatusPoller (coalescing, partial notFound, 404 fallback)
// - Host POST /requests/batch-status (ownership enforcement, multi-project batch, partial notFound)
// - Auto-advance state machine (happy path, pre-uploaded skip, failure stop, manual handoff)
// - Batch ZIP packaging & filename sanitization

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, unzipSync, zipSync } from '../.toolchain/npm-workspace/node_modules/fflate/esm/browser.js';
import { encodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { executeAutoAdvancePipeline } from '../src/modules/reskin/core/autoAdvance.ts';
import { combineBatchZipFiles, sanitizeFileSegment } from '../src/modules/reskin/core/batchFiles.ts';
import { describeGenerationModel, earlyFailure, inferPendingRunTaskSummary } from '../src/modules/reskin/messages.ts';
import {
  BatchStatusPoller, DEFAULT_CONCURRENCY, LocalComputeMutex, MAX_CONCURRENCY, MIN_CONCURRENCY, QueueCancelledError, RequestConcurrencyPool,
} from '../src/modules/reskin/scheduler.ts';
import { compileWorkflowPrompt, STYLE_LOCK_PROMPT, WORKFLOW_REFERENCE_RULE_VERSION } from '../src/modules/workflow-generation/prompts.ts';
import { createLocalWorkflowGenerationHost } from './host-modules/localWorkflowGenerationHost.mjs';
import { codeRoot, runTests } from './reskin-test-lib.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha = (bytes) => `sha256-${crypto.createHash('sha256').update(bytes).digest('hex')}`;
const png = (width, height, rgb) => {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([...rgb, 255], i);
  return encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba });
};
const capabilities = { maxReferenceCount: 4, supportedSizes: ['1024x1024', '1536x1024', '1024x1536'], supportsAlpha: true, maxBatchCount: 1 };
const model = { providerId: 'p', providerProfileId: 'pp', localModelId: 'm', remoteModelId: 'gpt-image-2', providerConfigRevision: 'r', manifestRevision: 'mr', operationProfileId: 'op', bindingId: 'b', requestCodecId: 'rc', resultCodecId: 'rr' };

function makeDesignRequest(projectId, ref) {
  const parameters = { size: '1536x1024', background: 'solid', backgroundColor: '#22cc44', quality: 'auto' };
  const references = [ref];
  const base = { outputKind: 'reskin-design', references, userPrompt: '', correctionPrompt: '', richness: 'standard', handheldScope: 'include', parameters, ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION };
  return {
    schemaVersion: 'workflow-generation-1',
    operationId: `op-${crypto.randomUUID()}`,
    projectId,
    outputKind: 'reskin-design',
    intent: 'new',
    userPrompt: '',
    correctionPrompt: '',
    finalPrompt: compileWorkflowPrompt(base),
    styleLockPrompt: STYLE_LOCK_PROMPT,
    styleLockVersion: 'short-style-4.8.1',
    styleLockHash: sha(Buffer.from(STYLE_LOCK_PROMPT)),
    styleLockSent: false,
    splitRuleId: null,
    richness: 'standard',
    handheldScope: 'include',
    ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
    ruleHash: sha(Buffer.from('reskin')),
    promptLanguage: 'en',
    model,
    capabilities,
    parameters,
    references,
    parentImageId: null,
  };
}

function fakeRecord(overrides = {}) {
  return {
    runId: 'run-auto-1',
    createdAt: '2026-12-22T08:00:00.000Z',
    templateId: '217双刀兵',
    templateVersion: 'v1',
    skinName: '冰霜',
    autoAdvance: true,
    userPrompt: '',
    status: 'waiting',
    checkpoint: 'design',
    requests: [{ kind: 'design', group: 0, plan: { sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: '#22cc44', slots: [], detailLossWarning: false }, note: '', operationId: null, finalPrompt: null, status: 'pending', errorCode: null, suspects: [], aspectMismatch: false }],
    picks: {},
    lastRepaint: null,
    sheetCount: 0,
    warnings: [],
    suspectRegions: [],
    errorCode: null,
    fake: true,
    remoteModelId: null,
    ...overrides,
  };
}

await runTests({
  async concurrencyPoolBoundsResizeAndCancels() {
    assert.equal(MIN_CONCURRENCY, 1);
    assert.equal(DEFAULT_CONCURRENCY, 10);
    assert.ok(MAX_CONCURRENCY >= DEFAULT_CONCURRENCY);
    assert.equal(new RequestConcurrencyPool(undefined, false).maxConcurrency, 10);

    const pool = new RequestConcurrencyPool(2, false);
    let active = 0, peak = 0, queuedCalls = 0;
    const releases = [];
    const startTask = async (key) => {
      const rel = await pool.acquire({ key, onQueued: () => { queuedCalls += 1; } });
      active += 1;
      peak = Math.max(peak, active);
      releases.push(() => { active -= 1; rel(); });
      return key;
    };

    const p1 = startTask('r1');
    const p2 = startTask('r2');
    const p3 = startTask('r3');
    const p4 = startTask('r4');
    const p5 = startTask('r5');
    await Promise.all([p1, p2]);
    assert.equal(peak, 2, 'peak active equals maxConcurrency=2');
    assert.equal(queuedCalls, 3, 'only overflow tasks fire onQueued');
    assert.equal(pool.getSnapshot().queuedCount, 3);

    // Cancel r4 while queued: rejects immediately with QueueCancelledError.
    let r4Err = null;
    p4.catch((err) => { r4Err = err; });
    assert.equal(pool.cancelQueued('r4'), 1);
    await sleep(10);
    assert.ok(r4Err instanceof QueueCancelledError, 'cancelled queued task rejects with QueueCancelledError');
    assert.equal(pool.getSnapshot().queuedCount, 2);

    // Increasing limit dynamically promotes r3 immediately.
    pool.setMaxConcurrency(3);
    await p3;
    assert.equal(peak, 3);
    assert.equal(pool.getSnapshot().queuedCount, 1);

    // Release one slot -> r5 runs.
    releases.shift()();
    await p5;
    while (releases.length) releases.shift()();
    assert.deepEqual([pool.getSnapshot().activeCount, pool.getSnapshot().queuedCount], [0, 0]);
  },

  async concurrencyPoolCooldownPausesDispatch() {
    const pool = new RequestConcurrencyPool(2, false);
    pool.triggerCooldown(80);
    let queued = false;
    const t0 = Date.now();
    const release = await pool.acquire({ key: 'cool', onQueued: () => { queued = true; } });
    const dt = Date.now() - t0;
    release();
    assert.equal(queued, true, 'cooldown forces queuing');
    assert.ok(dt >= 60, `waited for cooldown (${dt}ms)`);
  },

  async localComputeMutexSerializesFifo() {
    const mutex = new LocalComputeMutex();
    const order = [];
    let running = 0, peak = 0;
    await Promise.all([1, 2, 3, 4].map((n) => mutex.run(async () => {
      running += 1;
      peak = Math.max(peak, running);
      order.push(`start-${n}`);
      await sleep(15);
      order.push(`end-${n}`);
      running -= 1;
    })));
    assert.equal(peak, 1, 'mutex never overlaps local compute');
    assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2', 'start-3', 'end-3', 'start-4', 'end-4']);
  },

  async batchStatusPollerCoalescesAndFallsBack() {
    let batchCalls = 0;
    const poller = new BatchStatusPoller({
      windowMs: 25,
      batchFetch: async (items) => {
        batchCalls += 1;
        return items.map((item) => (
          item.operationId === 'op-missing'
            ? { operationId: item.operationId, projectId: item.projectId, notFound: true, receipt: null }
            : { operationId: item.operationId, projectId: item.projectId, notFound: false, receipt: { generationId: item.operationId, projectId: item.projectId, status: 'complete', outputs: [] } }
        ));
      },
      singleFetch: async () => { throw new Error('should not call singleFetch'); },
    });

    const settled = await Promise.allSettled([
      poller.poll('op-1', 'p-1'),
      poller.poll('op-2', 'p-2'),
      poller.poll('op-1', 'p-1'),
      poller.poll('op-missing', 'p-3'),
    ]);
    assert.equal(batchCalls, 1, 'all 4 concurrent polls merged into 1 batch call');
    assert.equal(settled[0].status, 'fulfilled');
    assert.equal(settled[1].status, 'fulfilled');
    assert.equal(settled[2].status, 'fulfilled');
    assert.equal(settled[3].status, 'rejected');
    assert.equal(settled[3].reason.code, 'WORKFLOW_REQUEST_NOT_FOUND');

    // Verify 404 fallback to singleFetch for legacy hosts.
    let singleCalls = 0;
    const fallbackPoller = new BatchStatusPoller({
      windowMs: 10,
      batchFetch: async () => { throw Object.assign(new Error('WORKFLOW_ROUTE_NOT_FOUND'), { code: 'WORKFLOW_ROUTE_NOT_FOUND', statusCode: 404 }); },
      singleFetch: async (operationId, projectId) => { singleCalls += 1; return { generationId: operationId, projectId, status: 'generating', outputs: [] }; },
    });
    const r = await fallbackPoller.poll('op-x', 'p-x');
    assert.equal(r.generationId, 'op-x');
    assert.equal(singleCalls, 1);
  },

  async hostBatchStatusEnforcesOwnershipAndHandlesPartialMissing() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsk-batch-'));
    const host = createLocalWorkflowGenerationHost({
      root, templateRoot: root,
      validateSelection: async () => capabilities,
      executeProvider: async (_session, input) => { input.markProviderIssued(); return { bytes: png(64, 64, [20, 180, 90]) }; },
    });
    const dispatch = (method, pathname, body) => host.dispatch({
      method, pathname: `/api/local-workflow-generation${pathname}`, body, searchParams: new URLSearchParams(), sessionHash: 's1',
    });
    const makeAndSubmit = async (rgb) => {
      const pid = `reskin-${crypto.randomBytes(16).toString('hex')}`;
      const bytes = png(32, 32, rgb);
      const refRes = await dispatch('POST', '/references', { projectId: pid, reference: { imageId: 'c', version: 'v1', sha256: sha(bytes), sourceKind: 'uploaded', roles: ['reskin-target-character'] }, base64: Buffer.from(bytes).toString('base64') });
      assert.equal(refRes.status, 200);
      const req = makeDesignRequest(pid, refRes.body);
      const sub = await dispatch('POST', '/requests', req);
      assert.equal(sub.status, 200);
      return { operationId: sub.body.generationId, projectId: pid };
    };

    const a = await makeAndSubmit([100, 50, 50]);
    const b = await makeAndSubmit([50, 50, 100]);
    await sleep(40);
    await host.settle();

    const batch = await dispatch('POST', '/requests/batch-status', {
      items: [a, b, { operationId: 'op-nonexistent', projectId: a.projectId }],
    });
    assert.equal(batch.status, 200, JSON.stringify(batch.body));
    assert.equal(batch.body.results.length, 3);
    assert.equal(batch.body.results[0].receipt.status, 'complete');
    assert.equal(batch.body.results[1].receipt.status, 'complete');
    assert.equal(batch.body.results[2].notFound, true);

    // Ownership spoofing must fail with 409.
    const spoof = await dispatch('POST', '/requests/batch-status', {
      items: [{ operationId: a.operationId, projectId: b.projectId }],
    });
    assert.equal(spoof.status, 409);
    assert.equal(spoof.body.error.code, 'WORKFLOW_OWNER_MISMATCH');

    // Verify component-workspace-host separates read vs write rate limits.
    const hostSource = fs.readFileSync(path.join(codeRoot, 'scripts', 'component-workspace-host.mjs'), 'utf8');
    assert.match(hostSource, /isReadRateTier\s*=\s*method\s*===\s*'GET'\s*\|\|/u);
    assert.match(hostSource, /const limit = isRead \? 1200 : 600;/u);
  },

  async autoAdvanceHappyPathSkipFailureAndManualHandoff() {
    // 1. Happy path: design -> acceptDesign -> drawPose -> acceptPose -> generateReskinRun -> preview
    let state = fakeRecord();
    const makeDeps = (targetTrace) => ({
      getRun: async () => structuredClone(state),
      setReskinMeta: async (_id, patch) => {
        if ('autoAdvance' in patch) state.autoAdvance = patch.autoAdvance;
        return structuredClone(state);
      },
      generateDesign: async () => {
        targetTrace.push('generateDesign');
        state.requests[0].status = 'received';
        return structuredClone(state);
      },
      acceptDesign: async () => {
        targetTrace.push('acceptDesign');
        state.design = 0;
        state.checkpoint = 'pose';
        return structuredClone(state);
      },
      drawPose: async () => {
        targetTrace.push('drawPose');
        state.requests.push({ kind: 'pose', group: 0, design: 0, plan: state.requests[0].plan, note: '', operationId: null, finalPrompt: null, status: 'received', errorCode: null, suspects: [], aspectMismatch: false });
        return structuredClone(state);
      },
      acceptPose: async () => {
        targetTrace.push('acceptPose');
        state.pose = state.requests.length - 1;
        state.checkpoint = 'sheets';
        state.requests.push({ kind: 'sheet', group: 0, plan: state.requests[0].plan, note: '', operationId: null, finalPrompt: null, status: 'pending', errorCode: null, suspects: [], aspectMismatch: false });
        return structuredClone(state);
      },
      generateReskinRun: async () => {
        targetTrace.push('generateReskinRun');
        const sheetReq = [...state.requests].reverse().find((req) => req.kind === 'sheet');
        if (sheetReq) sheetReq.status = 'received';
        state.checkpoint = 'generated';
        return structuredClone(state);
      },
      setReskinCheckpoint: async (_id, to) => {
        targetTrace.push(`checkpoint:${to}`);
        state.checkpoint = to;
        return structuredClone(state);
      },
    });

    const trace = [];
    const res1 = await executeAutoAdvancePipeline({
      runId: state.runId, choice: null, isStopped: () => false, isDeleted: () => false,
      onStepUpdate: () => {}, onRecordChanged: () => {}, deps: makeDeps(trace),
    });
    assert.equal(res1.status, 'reached-preview');
    assert.deepEqual(trace, ['generateDesign', 'acceptDesign', 'drawPose', 'acceptPose', 'generateReskinRun', 'checkpoint:preview']);
    assert.equal(state.autoAdvance, false, 'autoAdvance turned off upon reaching preview');

    // 2. Manual handoff right after design completes -> stops without calling acceptDesign or drawPose
    state = fakeRecord();
    let paused = false;
    const trace2 = [];
    const res2 = await executeAutoAdvancePipeline({
      runId: state.runId, choice: null, isStopped: () => paused, isDeleted: () => false,
      onStepUpdate: () => {}, onRecordChanged: () => {},
      deps: {
        ...makeDeps(trace2),
        generateDesign: async () => { trace2.push('generateDesign'); state.requests[0].status = 'received'; paused = true; return structuredClone(state); },
        acceptDesign: async () => { trace2.push('acceptDesign'); return structuredClone(state); },
      },
    });
    assert.equal(res2.status, 'paused-manual');
    assert.deepEqual(trace2, ['generateDesign']);
    assert.equal(state.checkpoint, 'design');
    assert.equal(state.autoAdvance, false);

    // 3. Failure during design -> stops immediately, preserves run at design, does not spend pose/sheet calls
    state = fakeRecord();
    const trace3 = [];
    const res3 = await executeAutoAdvancePipeline({
      runId: state.runId, choice: null, isStopped: () => false, isDeleted: () => false,
      onStepUpdate: () => {}, onRecordChanged: () => {},
      deps: {
        ...makeDeps(trace3),
        generateDesign: async () => {
          trace3.push('generateDesign');
          state.requests[0].status = 'failed';
          state.requests[0].errorCode = 'provider-http-504';
          state.errorCode = 'provider-http-504';
          return structuredClone(state);
        },
        acceptDesign: async () => { trace3.push('acceptDesign'); return structuredClone(state); },
      },
    });
    assert.equal(res3.status, 'failed');
    assert.equal(res3.errorCode, 'provider-http-504');
    assert.deepEqual(trace3, ['generateDesign']);
    assert.equal(state.autoAdvance, false);

    // 4. Pose QA gate: first pose fails template_bleed -> auto-rerolls once with fixPrompt -> second passes -> reaches preview
    state = fakeRecord();
    const trace4 = [];
    let qaCalls4 = 0;
    const res4 = await executeAutoAdvancePipeline({
      runId: state.runId, choice: null, isStopped: () => false, isDeleted: () => false,
      onStepUpdate: () => {}, onRecordChanged: () => {},
      deps: {
        ...makeDeps(trace4),
        drawPose: async (_id, note) => {
          trace4.push(`drawPose:${note}`);
          state.requests.push({ kind: 'pose', group: 0, design: 0, plan: state.requests[0].plan, note, operationId: null, finalPrompt: null, status: 'received', errorCode: null, suspects: [], aspectMismatch: false });
          return structuredClone(state);
        },
        auditPose: async (_id, poseIdx) => {
          qaCalls4 += 1;
          trace4.push(`auditPose:${poseIdx}:${qaCalls4}`);
          if (qaCalls4 === 1) {
            return {
              status: 'fail',
              templateBleed: true,
              anatomyDefect: true,
              poseMismatch: false,
              identityDrift: false,
              recommendedAction: 'reroll',
              summary: '检测到模板盔甲覆盖与叠肩',
              defects: [{ kind: 'template_bleed', severity: 'high', detail: '下身保留了模板盔甲' }],
              fixPrompt: '彻底清除模板绿甲，完整绘制目标角色',
            };
          }
          return {
            status: 'pass',
            templateBleed: false,
            anatomyDefect: false,
            poseMismatch: false,
            identityDrift: false,
            recommendedAction: 'accept',
            summary: '验收通过',
            defects: [],
            fixPrompt: '',
          };
        },
      },
    });
    assert.equal(res4.status, 'reached-preview');
    assert.deepEqual(trace4, [
      'generateDesign', 'acceptDesign',
      'drawPose:', 'auditPose:1:1',
      'drawPose:彻底清除模板绿甲，完整绘制目标角色', 'auditPose:2:2',
      'acceptPose', 'generateReskinRun', 'checkpoint:preview',
    ]);

    // 5. Pose QA gate: failing twice pauses safely at pose without calling acceptPose or generateReskinRun
    state = fakeRecord();
    const trace5 = [];
    const res5 = await executeAutoAdvancePipeline({
      runId: state.runId, choice: null, isStopped: () => false, isDeleted: () => false,
      onStepUpdate: () => {}, onRecordChanged: () => {},
      deps: {
        ...makeDeps(trace5),
        drawPose: async (_id, note) => {
          trace5.push(`drawPose:${note}`);
          state.requests.push({ kind: 'pose', group: 0, design: 0, plan: state.requests[0].plan, note, operationId: null, finalPrompt: null, status: 'received', errorCode: null, suspects: [], aspectMismatch: false });
          return structuredClone(state);
        },
        auditPose: async (_id, poseIdx) => {
          trace5.push(`auditPose:${poseIdx}`);
          return {
            status: 'fail',
            templateBleed: true,
            anatomyDefect: false,
            poseMismatch: false,
            identityDrift: false,
            recommendedAction: 'reroll',
            summary: '仍残留模板护甲',
            defects: [{ kind: 'template_bleed', severity: 'high', detail: '仍残留模板护甲' }],
            fixPrompt: '清除模板护甲',
          };
        },
      },
    });
    assert.equal(res5.status, 'paused-pose-qa');
    assert.equal(res5.poseQaSummary, '仍残留模板护甲');
    assert.equal(state.checkpoint, 'pose');
    assert.equal(state.autoAdvance, false);
    assert.deepEqual(trace5, [
      'generateDesign', 'acceptDesign',
      'drawPose:', 'auditPose:1',
      'drawPose:清除模板护甲', 'auditPose:2',
    ]);
  },

  batchZipDeduplicatesFoldersAndSanitizesNames() {
    assert.equal(sanitizeFileSegment('双刀兵:冰霜/测试*1'), '双刀兵-冰霜-测试-1');
    const sample = (skin) => ({
      'role.skel.bytes': new Uint8Array([1, 2, 3]),
      'role.atlas.txt': strToU8('role.png\n'),
      'role.png': png(4, 4, [10, 20, 30]),
      'parts/body.png': png(4, 4, [40, 50, 60]),
      'manifest.json': strToU8(JSON.stringify({ skin })),
    });
    const combined = combineBatchZipFiles([
      { folderName: '双刀兵-冰霜', files: sample('冰霜A') },
      { folderName: '双刀兵-冰霜', files: sample('冰霜B') },
      { folderName: '魔神张飞:暗黑', files: sample('暗黑') },
    ]);
    const archive = zipSync(combined);
    const files = unzipSync(archive);
    const keys = Object.keys(files);
    assert.ok(keys.includes('双刀兵-冰霜/manifest.json'));
    assert.ok(keys.includes('双刀兵-冰霜-2/manifest.json'));
    assert.ok(keys.includes('魔神张飞-暗黑/manifest.json'));
    assert.equal(JSON.parse(new TextDecoder().decode(files['双刀兵-冰霜/manifest.json'])).skin, '冰霜A');
    assert.equal(JSON.parse(new TextDecoder().decode(files['双刀兵-冰霜-2/manifest.json'])).skin, '冰霜B');
  },

  describeGenerationModelFormatsActiveModelInfo() {
    assert.deepEqual(describeGenerationModel(null, false), {});
    assert.deepEqual(describeGenerationModel({ modelName: 'gemini-nano-banana-3', remoteModelId: 'gemini-nano-banana-3' }, true), {});

    const sameName = describeGenerationModel({
      modelName: 'gemini-nano-banana-3',
      remoteModelId: 'gemini-nano-banana-3',
      providerName: 'DMXAPI',
      detail: { resolution: '2K', quality: 'auto' },
    }, false);
    assert.equal(sameName.modelName, 'gemini-nano-banana-3');
    assert.equal(sameName.modelDetail, '2K');
    assert.equal(sameName.modelTitle, '当前调用模型：gemini-nano-banana-3 · 接口：DMXAPI · 画质：2K');

    const aliased = describeGenerationModel({
      modelName: '香蕉3高速',
      remoteModelId: 'gemini-nano-banana-3-ssvip',
      providerName: '中转站A',
      detail: { resolution: '4K', quality: 'high' },
    }, false);
    assert.equal(aliased.modelName, '香蕉3高速 (gemini-nano-banana-3-ssvip)');
    assert.equal(aliased.modelDetail, '4K · 精细度高');
    assert.equal(aliased.modelTitle, '当前调用模型：香蕉3高速 (gemini-nano-banana-3-ssvip) · 接口：中转站A · 画质：4K · 精细度：高');
  },

  earlyFailureIgnoresInFlightAndPendingTaskInferenceRestoresPoseState() {
    const generatingPoseRec = fakeRecord({
      status: 'generating',
      checkpoint: 'pose',
      fake: false,
      design: 0,
      remoteModelId: 'idraw-gpt-image-2.5-sunburst',
      requests: [
        { kind: 'design', group: 0, plan: { sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: '#22cc44', slots: [], detailLossWarning: false }, note: '', operationId: 'op-d', finalPrompt: null, status: 'received', errorCode: null, suspects: [], aspectMismatch: false },
        { kind: 'pose', design: 0, group: 0, plan: { sheetIndex: 0, width: 1024, height: 1024, scale: 1, backgroundColor: '#22cc44', slots: [], detailLossWarning: false }, note: '', operationId: 'op-p1', finalPrompt: null, status: 'sent', modelName: 'GPT 2.5', remoteModelId: 'idraw-gpt-image-2.5-sunburst', errorCode: null, suspects: [], aspectMismatch: false },
        { kind: 'pose', design: 0, group: 0, trackRole: 'companion-pose', trackEntityId: 'mount-1', plan: { sheetIndex: 0, width: 1024, height: 1024, scale: 1, backgroundColor: '#22cc44', slots: [], detailLossWarning: false }, note: '', operationId: null, finalPrompt: null, status: 'pending', errorCode: null, suspects: [], aspectMismatch: false },
      ],
    });
    assert.equal(earlyFailure(generatingPoseRec, 'pose'), '', 'in-flight sent/pending pose must NOT report failure');

    const inferred = inferPendingRunTaskSummary(generatingPoseRec);
    assert.equal(inferred.kind, 'pose');
    assert.equal(inferred.runningAt, 'pose');
    assert.equal(inferred.subject, '同姿势图');
    assert.equal(inferred.stage, 'generating');
    assert.equal(inferred.redraw, false);
    assert.equal(inferred.modelName, 'GPT 2.5 (idraw-gpt-image-2.5-sunburst)');

    const failedPoseNoDesign = fakeRecord({
      status: 'waiting',
      checkpoint: 'pose',
      design: null,
      errorCode: 'PROVIDER_IDRAW_ADD_REJECTED',
      requests: [
        { kind: 'pose', group: 0, plan: { sheetIndex: 0, width: 1024, height: 1024, scale: 1, backgroundColor: '#22cc44', slots: [], detailLossWarning: false }, note: '', operationId: 'op-p2', finalPrompt: null, status: 'failed', errorCode: 'PROVIDER_IDRAW_ADD_REJECTED', suspects: [], aspectMismatch: false },
      ],
    });
    assert.ok(earlyFailure(failedPoseNoDesign, 'pose').includes('小绘拒绝'), 'failed pose with design=null and request.design=undefined must still report failure');
  },
});
