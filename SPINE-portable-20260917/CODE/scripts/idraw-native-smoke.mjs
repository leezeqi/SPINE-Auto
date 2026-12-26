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
import { createIdrawClient, isTokenExpired } from './host/idraw-client.mjs';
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
    assert.match(idrawReskinModelIssue('idraw-qwen-image-3.0') ?? '', /desc/u);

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
});
