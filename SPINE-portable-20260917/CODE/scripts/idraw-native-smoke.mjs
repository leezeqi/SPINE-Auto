#!/usr/bin/env node
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  IDRAW_DEFAULT_MODEL_ID,
  IDRAW_MANIFEST_REVISION,
  IDRAW_PROVIDER_ID,
  IDRAW_PROVIDER_PROFILE_ID,
  idrawReskinModelIssue,
} from '../src/domain/api-settings/idrawImageCatalog.ts';
import { reskinModelIssue } from '../src/domain/api-settings/dmxImageBindingManifest.ts';
import { encodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import {
  compileWorkflowPrompt,
  STYLE_LOCK_PROMPT,
  WORKFLOW_REFERENCE_RULE_VERSION,
} from '../src/modules/workflow-generation/prompts.ts';
import { createIdrawClient, fitPromptToIdrawLimit, isTokenExpired } from './host/idraw-client.mjs';
import { createIdrawCredentialStore, IDRAW_CREDENTIAL_FORMAT } from './host/idraw-credentials.mjs';
import { normalizeProviderImage } from './host/image-normalizer.mjs';
import { ProcessSessionStore } from './host/session-store.mjs';
import { createIdrawHost } from './host-modules/idrawHost.mjs';
import { createLocalWorkflowGenerationHost } from './host-modules/localWorkflowGenerationHost.mjs';
import { createProviderConfigProjectionHost } from './host-modules/providerConfigProjectionHost.mjs';
import { codeRoot, runTests } from './reskin-test-lib.mjs';

const sha = (bytes) => `sha256-${crypto.createHash('sha256').update(bytes).digest('hex')}`;
const samplePng = (width, height, rgb) => {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([...rgb, 255], i);
  return Buffer.from(encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba }));
};

function makeTempConfigPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-idraw-'));
  return { dir, configPath: path.join(dir, '.idraw-gpt.json') };
}

await runTests({
  'Windows DPAPI credential store round-trips windows-dpapi-v1 and reads legacy plaintext': () => {
    const { configPath } = makeTempConfigPath();
    const store = createIdrawCredentialStore({ projectRoot: codeRoot, configPath });
    assert.deepEqual(store.status(), { loggedIn: false, account: '', name: '', ou: '', expireIn: 0 });

    // Legacy plaintext record is readable without migration errors
    fs.writeFileSync(configPath, JSON.stringify({ token: 'legacy-tok', account: 'alice', name: '爱丽丝', expire_in: 1999999999 }), 'utf8');
    assert.equal(store.load()?.token, 'legacy-tok');
    assert.equal(store.status().loggedIn, true);
    assert.equal(store.status().name, '爱丽丝');

    // Saving upgrades to windows-dpapi-v1 and never writes plaintext password/token to disk
    store.save({ token: 'secret-token-xyz', expire_in: 1999999999, account: 'zhangsan', password: 'pw-not-plain', ou: 'sanguosha', name: '张三' });
    const rawOnDisk = fs.readFileSync(configPath, 'utf8');
    assert.equal(rawOnDisk.includes('secret-token-xyz'), false);
    assert.equal(rawOnDisk.includes('pw-not-plain'), false);
    const envelope = JSON.parse(rawOnDisk);
    assert.equal(envelope.format, IDRAW_CREDENTIAL_FORMAT);
    assert.equal(typeof envelope.ciphertext, 'string');

    const loaded = store.load();
    assert.equal(loaded?.token, 'secret-token-xyz');
    assert.equal(loaded?.password, 'pw-not-plain');
    assert.equal(loaded?.account, 'zhangsan');
    assert.equal(loaded?.ou, 'sanguosha');
    assert.equal(loaded?.name, '张三');

    // Status never exposes password or token
    const status = store.status();
    assert.equal('password' in status, false);
    assert.equal('token' in status, false);
    assert.equal(status.loggedIn, true);
    assert.equal(status.account, 'zhangsan');

    store.clear();
    assert.equal(store.status().loggedIn, false);
  },

  'session store keeps single-use bootstrap token semantics while supporting loopback sessions': () => {
    const token = crypto.randomBytes(32).toString('base64url');
    const sessions = new ProcessSessionStore(token);
    const bad = sessions.redeemBootstrapToken('wrong');
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'BOOTSTRAP_TOKEN_INVALID');

    const first = sessions.redeemBootstrapToken(token);
    assert.equal(first.ok, true);
    assert.ok(sessions.resolveSession(first.cookieValue));

    const replay = sessions.redeemBootstrapToken(token);
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'BOOTSTRAP_TOKEN_CONSUMED');

    const loop1 = sessions.issueLoopbackSession();
    const loop2 = sessions.issueLoopbackSession();
    assert.equal(loop1.ok, true);
    assert.equal(loop2.ok, true);
    assert.notEqual(loop1.cookieValue, loop2.cookieValue);
    assert.ok(sessions.resolveSession(loop1.cookieValue));
    assert.ok(sessions.resolveSession(loop2.cookieValue));
  },

  'token expiry handles Unix seconds, Unix ms, and relative TTL': () => {
    const nowMs = 1_800_000_000_000;
    assert.equal(isTokenExpired({ expire_in: 1_800_000_120 }, nowMs), false);
    assert.equal(isTokenExpired({ expire_in: 1_800_000_030 }, nowMs), true);
    assert.equal(isTokenExpired({ expire_in: nowMs + 120_000 }, nowMs), false);
    assert.equal(isTokenExpired({ expire_in: nowMs + 10_000 }, nowMs), true);
    assert.equal(isTokenExpired({ expire_in: 3600, saved_at: nowMs - 1000 }, nowMs), false);
    assert.equal(isTokenExpired({ expire_in: 30, saved_at: nowMs - 1000 }, nowMs), true);
  },

  'iDraw client handles login, auto re-login, GPT/Gemini execution, polling, and Host workflow end-to-end': async () => {
    const { configPath } = makeTempConfigPath();
    const credentials = createIdrawCredentialStore({ projectRoot: codeRoot, configPath });
    const fakeResultPng = samplePng(128, 128, [210, 60, 140]);
    let nowMs = 1_800_000_000_000;
    let loginCount = 0;
    let pollCount = 0;
    const apiLog = [];

    const requestRaw = async ({ url, method, headers, body }) => {
      const parsed = new URL(url);
      apiLog.push({ method, path: parsed.pathname, auth: headers.Authorization ?? null });
      if (parsed.pathname === '/front/api/auth/v1/accessor/login') {
        loginCount += 1;
        const req = JSON.parse(body.toString('utf8'));
        assert.equal(req.account, 'zhangsan');
        assert.equal(req.ou, 'sanguosha');
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({
            code: 0,
            data: {
              token: `tok-${loginCount}`,
              expire_in: Math.floor((nowMs + 300_000) / 1000),
              name: '张三',
            },
          })),
        };
      }
      if (parsed.pathname === '/upload/v1/image') {
        assert.equal(headers.Authorization, `tok-${loginCount}`);
        assert.match(headers['Content-Type'], /^multipart\/form-data; boundary=/u);
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({ code: 0, data: { urls: ['/static/ref-1.png'] } })),
        };
      }
      if (parsed.pathname === '/front/api/schedule/v1/gpt/photo/add') {
        const req = JSON.parse(body.toString('utf8'));
        assert.equal(req.action, 2);
        assert.ok(req.Payload.gpt_image_25_sunburst);
        assert.equal(req.Payload.gpt_image_25_sunburst.ratio, '3:2');
        assert.equal(req.Payload.gpt_image_25_sunburst.adaptive, '2k');
        assert.equal(req.Payload.gpt_image_25_sunburst.quality, 'high');
        assert.equal(req.Payload.gpt_image_25_sunburst.background, 'opaque');
        assert.equal(req.Payload.gpt_image_25_sunburst.images.length, 3);
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({ code: 0, data: { task_id: 'task-gpt-101' } })),
        };
      }
      if (parsed.pathname === '/front/api/schedule/v1/gemini/photo/add') {
        const req = JSON.parse(body.toString('utf8'));
        assert.equal(req.action, 1);
        assert.equal(req.Payload.banana_pro.resolution, '2K');
        assert.equal(req.Payload.banana_pro.aspect_ratio, '2:3');
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({ code: 0, data: { task_id: 'task-banana-202' } })),
        };
      }
      if (parsed.pathname === '/front/api/schedule/v2/jimeng/photo/add') {
        const req = JSON.parse(body.toString('utf8'));
        assert.equal(req.action, 6);
        assert.equal(req.Payload.ark55_gen_img.background, '透明');
        assert.equal(req.Payload.ark55_gen_img.layer_decomposition, false);
        assert.equal(req.Payload.ark55_gen_img.model, 'doubao-seedream-5-5-261028');
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({ code: 0, data: { task_id: 'task-jimeng-303' } })),
        };
      }
      if (parsed.pathname === '/front/api/schedule/v1/qwen/photo/add') {
        const req = JSON.parse(body.toString('utf8'));
        assert.equal(req.action, 0);
        assert.equal(req.Payload.qwen_image3.n, 1);
        assert.equal(req.Payload.qwen_image3.watermark, false);
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({ code: 0, data: { task_id: 'task-qwen-404' } })),
        };
      }
      if (parsed.pathname === '/front/api/schedule/v1/yc/diffusion') {
        const req = JSON.parse(body.toString('utf8'));
        assert.equal(req.version, '8.2');
        assert.equal(req.edit_mode, true);
        assert.equal(req.hd, true);
        assert.equal(req.ratio_w, 3);
        assert.equal(req.ratio_h, 2);
        assert.equal(req.init_images.length, 1);
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({ code: 0, data: { task_id: 'task-yc-505' } })),
        };
      }
      if (parsed.pathname === '/front/api/schedule/v1/task/list') {
        pollCount += 1;
        if (pollCount === 1) {
          return {
            statusCode: 200,
            headers: {},
            body: Buffer.from(JSON.stringify({ code: 0, data: { list: [{ task_id: 'task-gpt-101', status: 1, images: [] }] } })),
          };
        }
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({
            code: 0,
            data: {
              list: [
                { task_id: 'task-gpt-101', status: 2, images: [{ url: '/static/out-gpt.png' }] },
                { task_id: 'task-banana-202', status: 2, images: [{ url: '/static/out-banana.png' }] },
                { task_id: 'task-jimeng-303', status: 2, images: [{ url: '/static/out-jimeng.png' }] },
                { task_id: 'task-qwen-404', status: 2, images: [{ url: '/static/out-qwen.png' }] },
                { task_id: 'task-yc-505', status: 2, images: [{ url: '/static/out-yc.png' }] },
              ],
            },
          })),
        };
      }
      if (parsed.pathname.startsWith('/static/out-')) {
        return { statusCode: 200, headers: {}, body: fakeResultPng };
      }
      if (parsed.pathname === '/front/api/schedule/v1/qwen/photo/desc') {
        return { statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify({ code: 0, data: { max_images: 4 } })) };
      }
      throw new Error(`Unexpected path: ${parsed.pathname}`);
    };

    const idrawClient = createIdrawClient({
      credentials,
      requestRaw,
      pollIntervalMs: 1,
      pollTimeoutMs: 5_000,
      now: () => nowMs,
      sleep: async () => {},
    });
    const idrawHost = createIdrawHost({ idrawClient });

    // 1. Login strips @dobest.com and returns sanitized status
    const loginRes = await idrawHost.dispatch({
      method: 'POST',
      pathname: '/api/idraw/login',
      body: { account: ' zhangsan@dobest.com ', password: 'secret', ou: 'sanguosha' },
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.loggedIn, true);
    assert.equal(loginRes.body.account, 'zhangsan');
    assert.equal(loginRes.body.name, '张三');
    assert.equal(loginCount, 1);

    // 2. Model catalog and reskin eligibility
    assert.equal(reskinModelIssue(IDRAW_DEFAULT_MODEL_ID), null);
    assert.equal(reskinModelIssue('idraw-banana-pro'), null);
    assert.equal(reskinModelIssue('idraw-banana-2'), null);
    assert.equal(reskinModelIssue('idraw-jimeng-5.5'), null);
    assert.equal(reskinModelIssue('idraw-youchuan-v8.2'), null);
    assert.match(idrawReskinModelIssue('idraw-qwen-image-3.0') ?? '', /3 张参考图/u);

    // 3. Advance clock past expiry -> auto re-login transparently refreshes token
    nowMs += 260_000;
    const descRes = await idrawHost.dispatch({
      method: 'GET',
      pathname: '/api/idraw/desc',
      searchParams: new URLSearchParams('family=qwen&action=1'),
    });
    assert.equal(descRes.status, 200);
    assert.equal(loginCount, 2);
    assert.equal(descRes.body.data.data.max_images, 4);

    // 4. Projection host surfaces iDraw choices alongside configured providers
    const token = crypto.randomBytes(32).toString('base64url');
    const sessions = new ProcessSessionStore(token);
    const { cookieValue } = sessions.redeemBootstrapToken(token);
    const sessionHash = sessions.resolveSession(cookieValue);
    const projectionHost = createProviderConfigProjectionHost({
      sessions,
      providerCanaries: { ensurePending: () => ({ state: 'pending', updatedAt: new Date().toISOString() }) },
      getProjectionState: () => ({ status: 'empty', revision: 0 }),
      guardedProviderFetch: async () => { throw new Error('unexpected external fetch'); },
      allowLocalProviderFixture: false,
      normalizeProviderPng: (bytes) => normalizeProviderImage(codeRoot, bytes),
      idrawClient,
    });
    const catalog = projectionHost.projectProviderModelChoices(sessionHash, 'image-edit');
    const sunburst = catalog.choices.find((entry) => entry.remoteModelId === IDRAW_DEFAULT_MODEL_ID);
    const banana = catalog.choices.find((entry) => entry.remoteModelId === 'idraw-banana-pro');
    assert.ok(sunburst, 'sunburst should be projected');
    assert.ok(banana, 'banana pro should be projected');
    assert.equal(sunburst.providerId, IDRAW_PROVIDER_ID);
    assert.equal(sunburst.providerProfileId, IDRAW_PROVIDER_PROFILE_ID);
    assert.equal(sunburst.manifestRevision, IDRAW_MANIFEST_REVISION);
    assert.equal(sunburst.credentialConfigured, true);
    assert.equal(catalog.unavailable.some((entry) => entry.remoteModelId === 'idraw-qwen-image-3.0'), true);

    // 5. Local workflow generation host executes full reskin request via iDraw adapter
    const wfRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-idraw-wf-'));
    const wfHost = createLocalWorkflowGenerationHost({
      root: wfRoot,
      templateRoot: wfRoot,
      normalizeOutput: (bytes) => normalizeProviderImage(codeRoot, bytes),
      validateSelection: async (sh, request) => {
        const operation = request.references.length ? 'image-edit' : 'text-to-image';
        await projectionHost.runtimeProviderProfile(request.model, operation, sh);
        const candidate = projectionHost.configuredProviderCandidates(sh, operation).find((entry) => entry.choice.localModelId === request.model.localModelId);
        assert.ok(candidate?.credentialConfigured);
        return candidate.choice.capabilities;
      },
      executeProvider: async (sh, input) => {
        const frozen = input.request;
        const operation = frozen.references.length ? 'image-edit' : 'text-to-image';
        const current = await projectionHost.runtimeProviderProfile(frozen.model, operation, sh);
        const adapter = idrawClient.createHostImageAdapter({
          remoteModelId: current.idrawModel.remoteModelId,
          resolveArtifact: input.resolveArtifact,
          normalizePng: (bytes) => normalizeProviderImage(codeRoot, bytes),
          detail: { resolution: frozen.parameters.resolution, quality: frozen.parameters.quality },
          markProviderIssued: input.markProviderIssued,
        });
        return adapter.execute({
          request: {
            schemaVersion: 'image-execution-request-1',
            requestId: frozen.operationId,
            draftId: frozen.projectId,
            source: 'provider',
            operation,
            prompt: frozen.finalPrompt,
            promptHash: sha(Buffer.from(frozen.finalPrompt)),
            size: frozen.parameters.size,
            background: 'opaque',
            referenceArtifactRefs: frozen.references.map((ref) => ref.artifactRef),
          },
          onOutputReceived: input.onOutputReceived,
        });
      },
    });

    const projectId = `reskin-${crypto.randomBytes(16).toString('hex')}`;
    const putRef = async (name, sourceKind, roles, rgb) => {
      const bytes = samplePng(64, 64, rgb);
      const res = await wfHost.dispatch({
        method: 'POST',
        pathname: '/api/local-workflow-generation/references',
        sessionHash,
        body: { projectId, reference: { imageId: name, version: 'v1', sha256: sha(bytes), sourceKind, roles }, base64: bytes.toString('base64') },
      });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };
    const refs = [
      await putRef('sheet', 'composed', ['reskin-parts-sheet'], [10, 200, 10]),
      await putRef('char', 'uploaded', ['reskin-target-character'], [180, 180, 180]),
      await putRef('guide', 'composed', ['reskin-assembly-guide'], [40, 40, 200]),
    ];
    const parameters = { size: '1536x1024', background: 'solid', backgroundColor: '#808080', resolution: '2K', quality: 'high' };
    const modelSelection = {
      providerId: sunburst.providerId,
      providerProfileId: sunburst.providerProfileId,
      localModelId: sunburst.localModelId,
      remoteModelId: sunburst.remoteModelId,
      providerConfigRevision: sunburst.providerConfigRevision,
      manifestRevision: sunburst.manifestRevision,
      operationProfileId: sunburst.operationProfileId,
      bindingId: sunburst.bindingId,
      requestCodecId: sunburst.requestCodecId,
      resultCodecId: sunburst.resultCodecId,
    };
    const operationId = `idraw-op-${crypto.randomUUID()}`;
    const startRes = await wfHost.dispatch({
      method: 'POST',
      pathname: '/api/local-workflow-generation/requests',
      sessionHash,
      body: {
        schemaVersion: 'workflow-generation-1',
        operationId,
        projectId,
        outputKind: 'reskin-sheet',
        intent: 'new',
        userPrompt: '',
        correctionPrompt: '',
        finalPrompt: compileWorkflowPrompt({ outputKind: 'reskin-sheet', references: refs, userPrompt: '', correctionPrompt: '', richness: 'standard', handheldScope: 'include', parameters, ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION }),
        styleLockPrompt: STYLE_LOCK_PROMPT,
        styleLockVersion: 'short-style-4.8.1',
        styleLockHash: sha(Buffer.from(STYLE_LOCK_PROMPT)),
        styleLockSent: false,
        splitRuleId: null,
        richness: 'standard',
        handheldScope: 'include',
        ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
        ruleHash: sha(Buffer.from('reskin')),
        promptLanguage: 'zh',
        model: modelSelection,
        capabilities: sunburst.capabilities,
        parameters,
        references: refs,
        parentImageId: null,
      },
    });
    assert.equal(startRes.status, 200, JSON.stringify(startRes.body));
    await new Promise((resolve) => setImmediate(resolve));
    await wfHost.settle();
    const receiptRes = await wfHost.dispatch({
      method: 'GET',
      pathname: `/api/local-workflow-generation/requests/${operationId}`,
      searchParams: new URLSearchParams({ projectId }),
      sessionHash,
    });
    assert.equal(receiptRes.status, 200);
    assert.equal(receiptRes.body.status, 'complete', JSON.stringify(receiptRes.body));
    assert.equal(receiptRes.body.outputs.length, 1);
    assert.equal(receiptRes.body.outputs[0].width, 128);
    assert.equal(receiptRes.body.outputs[0].height, 128);

    // 6. Direct Banana Pro adapter verification
    const bananaAdapter = idrawClient.createHostImageAdapter({
      remoteModelId: 'idraw-banana-pro',
      resolveArtifact: () => ({ bytes: samplePng(32, 32, [20, 40, 60]), mediaType: 'image/png' }),
      normalizePng: (bytes) => normalizeProviderImage(codeRoot, bytes),
      detail: { resolution: '2K', quality: 'auto' },
    });
    const bananaOut = await bananaAdapter.execute({
      request: {
        schemaVersion: 'image-execution-request-1',
        requestId: 'banana-req-1',
        draftId: projectId,
        source: 'provider',
        operation: 'image-edit',
        prompt: 'test banana',
        promptHash: sha(Buffer.from('test banana')),
        size: '1024x1536',
        referenceArtifactRefs: ['ref-a'],
      },
    });
    assert.equal(bananaOut.remoteRequestId, 'task-banana-202');
    assert.equal(bananaOut.bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), true);

    // 6b. Jimeng 5.5 (transparent background), Qwen 3.0, and Youchuan V8.2 adapters
    const jimengOut = await idrawClient.createHostImageAdapter({
      remoteModelId: 'idraw-jimeng-5.5',
      resolveArtifact: () => ({ bytes: samplePng(32, 32, [20, 40, 60]), mediaType: 'image/png' }),
      normalizePng: (bytes) => normalizeProviderImage(codeRoot, bytes),
      detail: { resolution: '2K', quality: 'auto' },
    }).execute({
      request: {
        schemaVersion: 'image-execution-request-1',
        requestId: 'jm-req-1',
        draftId: projectId,
        source: 'provider',
        operation: 'image-edit',
        prompt: 'test jimeng',
        promptHash: sha(Buffer.from('test jimeng')),
        size: '1024x1024',
        background: 'transparent',
        referenceArtifactRefs: ['ref-a'],
      },
    });
    assert.equal(jimengOut.remoteRequestId, 'task-jimeng-303');

    const qwenOut = await idrawClient.createHostImageAdapter({
      remoteModelId: 'idraw-qwen-image-3.0',
      resolveArtifact: () => ({ bytes: samplePng(32, 32, [20, 40, 60]), mediaType: 'image/png' }),
      normalizePng: (bytes) => normalizeProviderImage(codeRoot, bytes),
      detail: { resolution: '2K', quality: 'auto' },
    }).execute({
      request: {
        schemaVersion: 'image-execution-request-1',
        requestId: 'qwen-req-1',
        draftId: projectId,
        source: 'provider',
        operation: 'image-edit',
        prompt: 'test qwen',
        promptHash: sha(Buffer.from('test qwen')),
        size: '1024x1024',
        referenceArtifactRefs: ['ref-a'],
      },
    });
    assert.equal(qwenOut.remoteRequestId, 'task-qwen-404');

    const ycOut = await idrawClient.createHostImageAdapter({
      remoteModelId: 'idraw-youchuan-v8.2',
      resolveArtifact: () => ({ bytes: samplePng(32, 32, [20, 40, 60]), mediaType: 'image/png' }),
      normalizePng: (bytes) => normalizeProviderImage(codeRoot, bytes),
      detail: { resolution: '2K', quality: 'auto' },
    }).execute({
      request: {
        schemaVersion: 'image-execution-request-1',
        requestId: 'yc-req-1',
        draftId: projectId,
        source: 'provider',
        operation: 'image-edit',
        prompt: 'test youchuan',
        promptHash: sha(Buffer.from('test youchuan')),
        size: '1536x1024',
        referenceArtifactRefs: ['ref-a'],
      },
    });
    assert.equal(ycOut.remoteRequestId, 'task-yc-505');

    // 7. Logout clears credentials and flips choices credentialConfigured to false
    const logoutRes = await idrawHost.dispatch({ method: 'POST', pathname: '/api/idraw/logout', body: {} });
    assert.equal(logoutRes.status, 200);
    assert.equal(logoutRes.body.loggedIn, false);
    const afterLogout = projectionHost.projectProviderModelChoices(sessionHash, 'image-edit');
    assert.equal(afterLogout.choices.find((entry) => entry.remoteModelId === IDRAW_DEFAULT_MODEL_ID)?.credentialConfigured, false);
  },

  'iDraw client retries once on server-side 401 and surfaces task failure / abort cleanly': async () => {
    const { configPath } = makeTempConfigPath();
    const credentials = createIdrawCredentialStore({ projectRoot: codeRoot, configPath });
    let loginCalls = 0;
    let uploadCalls = 0;
    let taskShouldFail = true;

    const requestRaw = async ({ url, headers }) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/front/api/auth/v1/accessor/login') {
        loginCalls += 1;
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({ code: 0, data: { token: `fresh-${loginCalls}`, expire_in: 1_999_999_999, name: '测试员' } })),
        };
      }
      if (parsed.pathname === '/upload/v1/image') {
        uploadCalls += 1;
        if (headers.Authorization === 'stale-tok') {
          return { statusCode: 401, headers: {}, body: Buffer.from(JSON.stringify({ code: 401, message: 'token expired' })) };
        }
        return { statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify({ code: 0, data: { urls: ['/static/ok.png'] } })) };
      }
      if (parsed.pathname === '/front/api/schedule/v1/gpt/photo/add') {
        return { statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify({ code: 0, data: { task_id: 'task-fail-1' } })) };
      }
      if (parsed.pathname === '/front/api/schedule/v1/task/list') {
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({
            code: 0,
            data: { list: [taskShouldFail ? { task_id: 'task-fail-1', status: 3, err_msg: 'content blocked' } : { task_id: 'task-fail-1', status: 1, images: [] }] },
          })),
        };
      }
      throw new Error(`Unexpected path: ${parsed.pathname}`);
    };

    credentials.save({ token: 'stale-tok', expire_in: 1_999_999_999, account: 'tester', password: 'pw', ou: '', name: '测试员' });
    const client = createIdrawClient({
      credentials,
      requestRaw,
      pollIntervalMs: 5,
      pollTimeoutMs: 5_000,
      sleep: async () => {},
    });

    // Server-side 401 triggers transparent single re-login and succeeds on retry
    const uploaded = await client.uploadReference(samplePng(16, 16, [10, 20, 30]), 'r.png', 'image/png');
    assert.match(uploaded, /\/static\/ok\.png$/u);
    assert.equal(loginCalls, 1);
    assert.equal(uploadCalls, 2);

    // Explicit platform failure (status === 3) reports outcomeKnown=true + PROVIDER_IDRAW_TASK_FAILED
    const adapter = client.createHostImageAdapter({
      remoteModelId: IDRAW_DEFAULT_MODEL_ID,
      resolveArtifact: () => ({ bytes: samplePng(16, 16, [10, 20, 30]), mediaType: 'image/png' }),
      normalizePng: (bytes) => bytes,
    });
    await assert.rejects(
      adapter.execute({
        request: {
          schemaVersion: 'image-execution-request-1',
          requestId: 'fail-req',
          draftId: 'reskin-00000000000000000000000000000000',
          source: 'provider',
          operation: 'image-edit',
          prompt: 'fail test',
          promptHash: sha(Buffer.from('fail test')),
          size: '1024x1024',
          referenceArtifactRefs: ['ref-1'],
        },
      }),
      (err) => err?.code === 'PROVIDER_IDRAW_TASK_FAILED' && err?.outcomeKnown === true,
    );

    // Aborted signal cancels cleanly before upload
    taskShouldFail = false;
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      adapter.execute({
        request: {
          schemaVersion: 'image-execution-request-1',
          requestId: 'abort-req',
          draftId: 'reskin-00000000000000000000000000000000',
          source: 'provider',
          operation: 'image-edit',
          prompt: 'abort test',
          promptHash: sha(Buffer.from('abort test')),
          size: '1024x1024',
          referenceArtifactRefs: ['ref-1'],
        },
        signal: ac.signal,
      }),
      (err) => err?.code === 'PROVIDER_IDRAW_CANCELLED',
    );
  },

  'iDraw dynamic model pull discovers brand-new models, follows 302 desc, persists user toggles, and updates host projection': async () => {
    const { dir, configPath } = makeTempConfigPath();
    const catalogPath = path.join(dir, 'catalog.json');
    const credentials = createIdrawCredentialStore({ projectRoot: codeRoot, configPath });
    credentials.save({ token: 'tok-live', expire_in: 1_999_999_999, account: 'tester', password: 'pw', ou: '', name: '测试员' });

    const fakeHtml = '<html><head><script type="module" src="/js/index-TEST.js"></script><link rel="modulepreload" href="/js/component-common-TEST.js"></head></html>';
    const fakeIndexJs = 'console.log({release:"3.14.0-deadbeef"})';
    const fakeCommonJs = [
      'const m=It("menu",()=>({key:"gDraw",children:[{key:"drawGpt",label:"GPT"},{key:"drawGemini",label:"Gemini"},{key:"drawJimeng",label:"即梦"},{key:"drawQwen",label:"Qwen"},{key:"drawYouchuan",label:"悠船"},{key:"drawFlux",label:"Flux"}]}));',
      'var Sl=(e=>(e[e.gpt_image_3=3]="gpt_image_3",e[e.gpt_image_25_sunburst=2]="gpt_image_25_sunburst",e))(Sl||{});',
      'const Qo=[{id:3,subType:704,name:"GPT Image 3",desc:"全新下一代模型",note:"by: gpt-image-3"},{id:2,subType:703,name:"GPT Image 2.5 Sunburst",desc:"质量优先",note:"by: gpt-image-2.5-sunburst"}];',
      'It("drawGptFlow",()=>{const e=I([...Qo]);return{e}});',
      'var $l=(e=>(e[e.banana_pro=1]="banana_pro",e))($l||{});',
      'const qo=[{id:1,subType:502,name:"Nano Banana Pro",desc:"专业",note:"by: gemini-3-pro-image-preview"}];',
      'It("drawGeminiFlow",()=>{const e=I([...qo]);return{e}});',
      'var Dl=(e=>(e[e.ark55_gen_img=6]="ark55_gen_img",e[e.ark5_gen_img=4]="ark5_gen_img",e))(Dl||{});',
      'const Zo=[{id:6,subType:307,name:"图片5.5",desc:"透明分层",note:"by: doubao-seedream-5-5-261028"},{id:4,subType:305,name:"图片5.0",desc:"旧版",disabled:!0}];',
      'It("imageJiMengFlow",()=>{const e=I([...Zo]);return{e}});',
      'var Ml=(e=>(e[e.qwen_image3=0]="qwen_image3",e))(Ml||{});',
      'const Yo=[{id:0,subType:901,name:"Qwen-Image-3.0",desc:"通义图像",note:"by: qwen-image-3.0"}];',
      'It("useDrawQwenFlowStore",()=>{const e=I([...Yo]);return{e}});',
      'const qd=[{id:"v8.2",subType:13,name:"Model V8.2",desc:"原生2K",poster:"/static/youchuan/IMAGEYC-v8-2.png"}];',
      'const chunk="./view-drawyouchuan-TEST.js";',
    ].join('\n');
    const fakeYcJs = 'const Te={version:1,hd:L,edit_mode:j,init_images:r},Ce={[o.V8_2]:Te};';

    const requestRaw = async ({ url }) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/') return { statusCode: 200, headers: {}, body: Buffer.from(fakeHtml) };
      if (parsed.pathname === '/js/index-TEST.js') return { statusCode: 200, headers: {}, body: Buffer.from(fakeIndexJs) };
      if (parsed.pathname === '/js/component-common-TEST.js') return { statusCode: 200, headers: {}, body: Buffer.from(fakeCommonJs) };
      if (parsed.pathname === '/js/view-drawyouchuan-TEST.js') return { statusCode: 200, headers: {}, body: Buffer.from(fakeYcJs) };
      if (parsed.pathname === '/front/api/schedule/v1/gpt/photo/desc') {
        const a = parsed.searchParams.get('action');
        if (a === '3') return { statusCode: 302, headers: { location: '/assets/dynamic/gpt-args.dynamic.GptImage3GenImgReq.json' }, body: Buffer.from('{}') };
        if (a === '2') return { statusCode: 302, headers: { location: '/assets/dynamic/gpt-args.dynamic.GptImage25SunburstGenImgReq.json' }, body: Buffer.from('{}') };
        return { statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify({ code: 0, message: '', data: {} })) };
      }
      if (parsed.pathname === '/assets/dynamic/gpt-args.dynamic.GptImage3GenImgReq.json') {
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({
            model: { default: 'gpt-image-3' },
            adaptive: { options: [{ name: '1k' }, { name: '2k' }, { name: '4k' }] },
            quality: { options: [{ value: 'low' }, { value: 'high' }, { value: 'max' }] },
            images: { max_len: 16 },
            background: { options: [{ value: 'opaque' }, { value: 'transparent' }] },
          })),
        };
      }
      if (parsed.pathname === '/assets/dynamic/gpt-args.dynamic.GptImage25SunburstGenImgReq.json') {
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({
            model: { default: 'gpt-image-2.5-sunburst' },
            adaptive: { options: [{ name: '1k' }, { name: '2k' }, { name: '4k' }] },
            quality: { options: [{ value: 'low' }, { value: 'high' }] },
            images: { max_len: 14 },
            background: { options: [{ value: 'opaque' }, { value: 'transparent' }] },
          })),
        };
      }
      if (parsed.pathname === '/front/api/schedule/v2/jimeng/photo/desc' && parsed.searchParams.get('action') === '6') {
        return {
          statusCode: 302,
          headers: { location: '/assets/dynamic/jm-args.dynamic.JmPhotoArk55GenImgReq.json' },
          body: Buffer.from('{}'),
        };
      }
      if (parsed.pathname === '/assets/dynamic/jm-args.dynamic.JmPhotoArk55GenImgReq.json') {
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({
            model: { default: 'doubao-seedream-5-5-261028' },
            adaptive: { options: [{ name: '1k' }, { name: '2k' }] },
            images: { max_len: 10 },
            background: { options: ['自动', '透明', '不透明'] },
            layer_decomposition: { default: false },
          })),
        };
      }
      return { statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify({ code: 0, message: '', data: {} })) };
    };

    const idrawClient = createIdrawClient({ credentials, catalogPath, requestRaw });
    const idrawHost = createIdrawHost({ idrawClient });

    const pullRes = await idrawHost.dispatch({ method: 'POST', pathname: '/api/idraw/models/pull', body: {} });
    assert.equal(pullRes.status, 200, JSON.stringify(pullRes.body));
    assert.equal(pullRes.body.appRelease, '3.14.0-deadbeef');
    const gpt3 = pullRes.body.models.find((m) => m.remoteModelId === 'idraw-gpt-gpt_image_3');
    assert.ok(gpt3, 'brand-new GPT Image 3 should be discovered dynamically');
    assert.equal(gpt3.ready, true);
    assert.equal(gpt3.isNew, true);
    assert.equal(gpt3.maxReferenceCount, 16);
    assert.equal(gpt3.supportsAlpha, true);

    const fluxTab = pullRes.body.models.find((m) => m.family === 'unknown' && m.payloadKey === 'drawFlux');
    assert.ok(fluxTab, 'brand-new unknown draw tab Flux should be surfaced');
    assert.equal(fluxTab.ready, false);

    const offModel = pullRes.body.models.find((m) => m.payloadKey === 'ark5_gen_img');
    assert.equal(offModel?.disabledOnServer, true);
    assert.equal(offModel?.ready, false);

    // Enable the brand-new GPT Image 3 + Jimeng 5.5 + Youchuan V8.2
    const enableRes = await idrawHost.dispatch({
      method: 'POST',
      pathname: '/api/idraw/models/enabled',
      body: { enabledModelIds: ['idraw-gpt-gpt_image_3', 'idraw-jimeng-5.5', 'idraw-youchuan-v8.2'] },
    });
    assert.equal(enableRes.status, 200);
    assert.deepEqual(enableRes.body.enabledModelIds, ['idraw-gpt-gpt_image_3', 'idraw-jimeng-5.5', 'idraw-youchuan-v8.2']);

    // Reload from disk in a fresh client instance -> pulled catalog and user toggles persist!
    const reloadedClient = createIdrawClient({ credentials, catalogPath, requestRaw });
    const token = crypto.randomBytes(32).toString('base64url');
    const sessions = new ProcessSessionStore(token);
    const { cookieValue } = sessions.redeemBootstrapToken(token);
    const sessionHash = sessions.resolveSession(cookieValue);
    const projectionHost = createProviderConfigProjectionHost({
      sessions,
      providerCanaries: { ensurePending: () => ({ state: 'pending', updatedAt: new Date().toISOString() }) },
      getProjectionState: () => ({ status: 'empty', revision: 0 }),
      guardedProviderFetch: async () => { throw new Error('unexpected'); },
      allowLocalProviderFixture: false,
      normalizeProviderPng: (bytes) => bytes,
      idrawClient: reloadedClient,
    });
    const catalog = projectionHost.projectProviderModelChoices(sessionHash, 'image-edit');
    const projectedIds = catalog.choices.map((c) => c.remoteModelId).sort();
    assert.deepEqual(projectedIds, ['idraw-gpt-gpt_image_3', 'idraw-jimeng-5.5', 'idraw-youchuan-v8.2']);
    const gpt3Choice = catalog.choices.find((c) => c.remoteModelId === 'idraw-gpt-gpt_image_3');
    assert.equal(gpt3Choice?.capabilities.maxReferenceCount, 16);
    assert.equal(gpt3Choice?.capabilities.supportsAlpha, true);

    // Smart prompt compaction respects Jimeng 1000-char limit while keeping 【背景要求】 and VLM review notes intact
    const longSpPrompt = [
      '【参考图说明】\n图1：模板姿态底图（' + '细节描述'.repeat(60) + '）。\n图2：新角色三视图设定图（' + '服装细节'.repeat(60) + '）。',
      '【参考优先级】\n图1仅对站姿动作具有最高权威；图2对服装外观具有最高权威。',
      '【补充说明与槽位约束】\n视觉审稿补充：保持朱红漆面与暖金镶边，不画多余配饰。',
      '【绘制要求】\n' + '请严格按照图1姿势与位置完整重绘独立主体并保持画风一致。'.repeat(25),
      '【背景要求】\n统一使用均匀纯色 #21d9d9 背景。',
    ].join('\n\n');
    assert.ok(longSpPrompt.length > 1200);
    const compacted = fitPromptToIdrawLimit(longSpPrompt, 1000);
    assert.ok(compacted.length <= 1000, `compacted length ${compacted.length} should be <= 1000`);
    assert.ok(compacted.includes('【背景要求】') && compacted.includes('#21d9d9'), 'background requirement must be preserved');
    assert.ok(compacted.includes('视觉审稿补充：保持朱红漆面与暖金镶边'), 'VLM review guidance must be preserved');
    assert.equal(compacted.includes('【参考优先级】'), false, 'redundant priority section dropped first');
  },
});
