// Browser checks for one-click reskin, run in the page /reskin-checks served by reskin-browser-server.mjs
// and opened in the built-in browser (Playwright's Chromium is no longer shipped).
// Module checks import the runner directly; page checks drive the real app inside a same-origin iframe.
// Every request goes to the local fake provider; nothing is sent to the network or paid for.

import { runDetailChecks } from './detailChecks.mjs';
import { runPartWidenChecks } from './partWidenChecks.mjs';
import { clearTemplateLibrary, runTemplateChecks } from './templateChecks.mjs';
import { runUploadChecks } from './uploadChecks.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function assert(value, message) { if (!value) throw new Error(message); }
async function until(test, timeout = 10_000, what = 'condition') {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(40);
  }
}
const same = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
const accessibleName = (element) => (element.getAttribute('aria-label') ?? element.textContent ?? '').replace(/\s+/gu, ' ').trim();
const matches = (text, name) => (name instanceof RegExp ? name.test(text) : text.includes(name));

/** The app under test, in an iframe of this page (same origin, so its DOM and modules are reachable). */
class Frame {
  constructor(host) { this.el = document.createElement('iframe'); host.replaceChildren(this.el); }
  get win() { return this.el.contentWindow; }
  get doc() { return this.el.contentDocument; }
  async goto(url) { const loaded = new Promise((resolve) => this.el.addEventListener('load', resolve, { once: true })); this.el.src = url; await loaded; }
  async reload() { const loaded = new Promise((resolve) => this.el.addEventListener('load', resolve, { once: true })); this.win.location.reload(); await loaded; }
  $(selector) { return this.doc?.querySelector(selector) ?? null; }
  $$(selector) { return [...(this.doc?.querySelectorAll(selector) ?? [])]; }
  wait(selector, timeout = 60_000) { return until(() => this.$(selector), timeout, selector); }
  gone(selector, timeout = 10_000) { return until(() => !this.$(selector), timeout, `${selector} to go`); }
  buttons(name) { return this.$$('button').filter((button) => matches(accessibleName(button), name)); }
  waitButton(name, timeout = 30_000) { return until(() => this.buttons(name)[0], timeout, `button ${name}`); }
  within(selector, text) { return this.$$(selector).find((element) => (element.textContent ?? '').includes(text)) ?? null; }
  waitText(pattern, timeout = 10_000) { return until(() => matches(this.doc?.body?.innerText ?? '', pattern), timeout, `text ${pattern}`); }
  byLabel(label) { return this.$(`[aria-label="${label}"]`); }
  setFile(selector, bytes, name = 'lx.png') {
    const input = this.$(selector); const data = new this.win.DataTransfer();
    data.items.add(new this.win.File([bytes], name, { type: 'image/png' }));
    input.files = data.files; input.dispatchEvent(new this.win.Event('change', { bubbles: true }));
  }
  setValue(element, value) {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set;
    setter.call(element, value);
    element.dispatchEvent(new this.win.Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  }
  import(path) { return this.win.eval(`import(${JSON.stringify(path)})`); }
}

export async function runReskinChecks({ print, only, frameHost }) {
  const passed = [], failed = [];
  const check = async (name, test) => {
    if (only && !only.includes(name)) return;
    try { await test(); passed.push(name); print(`PASS ${name}`); }
    catch (error) { failed.push(name); print(`FAIL ${name}: ${error?.stack ?? error}`); }
  };
  await new Promise((resolve) => { const request = indexedDB.deleteDatabase('spine-reskin'); request.onsuccess = request.onerror = request.onblocked = resolve; });
  for (const key of ['spine-theme', 'spine-reskin-last-template']) localStorage.removeItem(key);
  const runner = await import('/src/modules/reskin/runner.ts');
  const storage = await import('/src/modules/reskin/storage.ts');
  const { decodeBrowserRgbaPng, encodeBrowserRgbaPng } = await import('/src/modules/image-processing/browserPngCodec.ts');
  const { unzipSync } = await import('/.toolchain/npm-workspace/node_modules/fflate/esm/browser.js');
  const catalog = await (await fetch('/template-assets/catalog.json')).json();
  const template = (id) => catalog.templates.find((entry) => entry.templateId === id);
  const pngBytes = (width, height, pixel) => {
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) rgba.set(pixel(x, y), (y * width + x) * 4);
    return encodeBrowserRgbaPng({ width, height, rgba });
  };
  const pngBlob = (width, height, pixel) => new Blob([pngBytes(width, height, pixel)], { type: 'image/png' });
  const reference = pngBlob(512, 512, (x, y) => [180 + (x % 50), 60 + (y % 40), 200, 255]);
  const referencePng = pngBytes(512, 512, (x, y) => [150 + (x % 60), 80 + (y % 50), 210, 255]);
  const weaponPicture = pngBlob(120, 360, (x) => (x > 40 && x < 80 ? [90, 50, 30, 255] : [0, 0, 0, 0]));
  const weaponPng = pngBytes(120, 360, (x) => (x > 40 && x < 80 ? [90, 50, 30, 255] : [0, 0, 0, 0]));
  const gptChoice = { id: 'm1', label: 'gpt', providerId: 'p', providerProfileId: 'pp', localModelId: 'm', remoteModelId: 'gpt-image-2', providerConfigRevision: 'r', manifestRevision: 'mr', operationProfileId: 'op', bindingId: 'b', requestCodecId: 'rc', resultCodecId: 'rr', providerName: 'DMX', modelName: 'gpt-image-2', credentialConfigured: true, verificationState: 'live_verified', capabilities: { maxReferenceCount: 4, supportedSizes: ['1024x1024', '1536x1024', '1024x1536'], supportsAlpha: true, maxBatchCount: 1, resolutions: ['1K', '2K', '4K'], qualities: ['auto', 'low', 'medium', 'high'] } };
  const providerCalls = async () => (await fetch('/reskin-smoke/provider-calls')).json();
  const listRuns = () => storage.listRuns();

  // Fake service deps for interruption / status cases; counts every call.
  const fakeDeps = (statusFor) => {
    const calls = { prepare: 0, start: 0, get: 0, receive: 0, cancel: 0 };
    const receipts = new Map();
    return {
      pollMs: 20, calls,
      prepare: async (input) => { calls.prepare += 1; return { operationId: `op-${crypto.randomUUID()}`, projectId: input.projectId, outputKind: input.outputKind, parameters: input.parameters, references: [], finalPrompt: 'p', model: input.model }; },
      start: async (request) => { calls.start += 1; const receipt = { generationId: request.operationId, projectId: request.projectId, request, status: 'generating', providerIssued: true, outputs: [], errorCode: null, cancelled: false }; receipts.set(request.operationId, receipt); return receipt; },
      get: async (operationId) => { calls.get += 1; const receipt = receipts.get(operationId); return { ...receipt, ...statusFor(receipt, calls) }; },
      receive: async (receipt, save) => { calls.receive += 1; const [w, h] = receipt.request.parameters.size.split('x').map(Number); const hex = receipt.request.parameters.backgroundColor; const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); await save({ request: receipt.request, generationId: receipt.generationId, outputIndex: 0, sha256: '', width: w, height: h, blob: pngBlob(w, h, () => [...rgb, 255]) }); },
      cancel: async (operationId) => { calls.cancel += 1; const receipt = receipts.get(operationId); if (receipt) receipt.cancelledByUser = true; return receipt; },
    };
  };
  // 开始换皮 then 开始生成: lay out the sheets (step ①, sends nothing), then send them (step ②).
  const startRun = async (input, onProgress, deps) => {
    const prepared = await runner.prepareReskinRun(input);
    assert(prepared.status === 'waiting' && prepared.checkpoint === 'sheets', `prepared ${prepared.status}/${prepared.checkpoint}`);
    input.onRunId?.(prepared.runId);
    return runner.generateReskinRun(prepared.runId, input.choice, onProgress, deps);
  };
  const gate = () => { let open; const promise = new Promise((resolve) => { open = resolve; }); return { promise, open }; };

  await clearTemplateLibrary();
  await check('fakeModeFullRun', async () => {
    const stages = [];
    const record = await startRun({ template: template('205张让'), reference, userPrompt: '', choice: null, fake: true }, (stage) => stages.push(stage));
    assert(record.status === 'waiting' && record.checkpoint === 'generated', `status ${record.status}/${record.checkpoint} ${record.errorCode}`);
    assert(JSON.stringify(record.requests.map((r) => r.kind)) === JSON.stringify(['sheet']), `no weapon request without weapon reference: ${record.requests.map((r) => r.kind)}`);
    assert(!('fuchen1' in record.picks), 'template original weapon kept untouched without weapon reference');
    assert(JSON.stringify(stages.filter((s, i) => stages.indexOf(s) === i)) === JSON.stringify(['generating', 'processing', 'done']), `stages ${stages}`);
    assert((await storage.getRun(record.runId)).status === 'waiting', 'stored status');
    const zip = unzipSync(new Uint8Array(await (await runner.exportReskinRunZip(record.runId)).arrayBuffer()));
    const pageNames = new TextDecoder().decode(zip['enemy_0205.atlas.txt']).split('\n').filter((line) => line.endsWith('.png'));
    assert(pageNames[0] === 'enemy_0205.png' && pageNames.every((name) => zip[name]), `pages ${pageNames}`);
    assert(Object.keys(zip).filter((name) => name.startsWith('parts/')).length === 24, '24 redrawn character parts (weapon kept as template original)');
    assert(zip['manifest.json'] && JSON.parse(new TextDecoder().decode(zip['manifest.json'])).templateId === '205张让', 'manifest');
  });
  await check('realModeThroughHost', async () => {
    const before = (await providerCalls()).length;
    const record = await startRun({ template: template('217双刀兵'), reference, userPrompt: '', choice: gptChoice, fake: false }, () => {}, { ...runner.defaultReskinDeps, pollMs: 50 });
    assert(record.status === 'waiting', `status ${record.status} ${record.errorCode}`);
    const calls = (await providerCalls()).slice(before);
    assert(calls.length === 1, `provider calls without weapon reference: ${calls.length}`);
    assert(JSON.stringify(calls[0].references) === JSON.stringify(['reskin-parts-sheet', 'reskin-target-character', 'reskin-assembly-guide']), `refs ${calls[0].references}`);
    assert(!('wuqi' in record.picks), 'weapon kept as template original');
    assert(record.suspectRegions.length === 0, `suspect ${record.suspectRegions}`);
  });
  await check('repaintThroughHost', async () => {
    // Without a weapon reference: repainting the weapon without a reference recolors in template outline ('reskin-sheet');
    // repainting the weapon WITH a reference reshapes it via 'reskin-weapon'.
    const deps = { ...runner.defaultReskinDeps, pollMs: 50 };
    const before = (await providerCalls()).length;
    const record = await startRun({ template: template('217双刀兵'), reference, userPrompt: '', choice: gptChoice, fake: false }, () => {}, deps);
    const recolor = await runner.repaintReskinParts(record.runId, { regions: ['wuqi'], note: '改成金色', choice: gptChoice }, () => {}, deps);
    assert(recolor.errorCode === null && recolor.failedRegions.length === 0, `recolor ${recolor.errorCode} ${recolor.failedRegions}`);
    const reshape = await runner.repaintReskinParts(record.runId, { regions: ['wuqi'], note: '换成毛笔', choice: gptChoice, reference: weaponPicture }, () => {}, deps);
    assert(reshape.errorCode === null && reshape.failedRegions.length === 0, `reshape ${reshape.errorCode} ${reshape.failedRegions}`);
    const calls = (await providerCalls()).slice(before);
    assert(calls.length === 3, `provider calls ${calls.length}`);
    assert(calls[1].outputKind === 'reskin-sheet' && JSON.stringify(calls[1].references) === JSON.stringify(['reskin-parts-sheet', 'reskin-target-character', 'reskin-assembly-guide', 'reskin-style-anchor']), `recolor refs ${JSON.stringify(calls[1])}`);
    assert(calls[2].outputKind === 'reskin-weapon' && JSON.stringify(calls[2].references) === JSON.stringify(['reskin-weapon-canvas', 'reskin-target-weapon', 'reskin-target-character', 'reskin-assembly-guide']), `reshape refs ${JSON.stringify(calls[2])}`);
    assert(reshape.record.picks.wuqi === 2 && reshape.record.status === 'waiting', `pick ${reshape.record.picks.wuqi} ${reshape.record.status}`);
  });
  const waitFor = async (test) => until(test, 10_000, 'condition reached');
  await check('transientFailuresAreRetriedInSession', async () => {
    // A Wi-Fi blip while waiting, and a failed download of the result, must not strand the paid request.
    const deps = fakeDeps(() => ({ status: 'complete', outputs: [{ outputIndex: 0, acknowledged: false, available: true }] }));
    const realGet = deps.get, realReceive = deps.receive; let getFailures = 2, receiveFailures = 1;
    deps.get = async (...args) => { if (getFailures-- > 0) throw new TypeError('Failed to fetch'); return realGet(...args); };
    deps.receive = async (...args) => { if (receiveFailures-- > 0) throw new Error('WORKFLOW_OUTPUT_UNREADABLE'); return realReceive(...args); };
    const record = await startRun({ template: template('506魔神张角'), reference, weaponReference: weaponPicture, userPrompt: '', choice: gptChoice, fake: false }, () => {}, deps);
    assert(record.status === 'waiting', `status ${record.status} ${record.errorCode}`);
    assert(deps.calls.start === 2, `start ${deps.calls.start} (sheet + weapon)`);
  });
  await check('startWithUnknownOutcomeIsStillReceived', async () => {
    const deps = fakeDeps(() => ({ status: 'complete', outputs: [{ outputIndex: 0, acknowledged: false, available: true }] }));
    const realStart = deps.start;
    deps.start = async (...args) => { await realStart(...args); throw new TypeError('Failed to fetch'); }; // Host got it, the reply was lost
    const record = await startRun({ template: template('506魔神张角'), reference, weaponReference: weaponPicture, userPrompt: '', choice: gptChoice, fake: false }, () => {}, deps);
    assert(record.status === 'waiting', `status ${record.status} ${record.errorCode}`);
    assert(deps.calls.start === 2, `start ${deps.calls.start} (sheet + weapon)`);
  });
  await check('cancelWhileUploadingSendsNothing', async () => {
    const deps = fakeDeps(() => ({ status: 'complete', outputs: [{ outputIndex: 0, acknowledged: false, available: true }] }));
    const uploading = gate(); const realPrepare = deps.prepare; let entered = false;
    deps.prepare = async (...args) => { entered = true; await uploading.promise; return realPrepare(...args); };
    let runId = '';
    const running = startRun({ template: template('205张让'), reference, userPrompt: '', choice: gptChoice, fake: false, onRunId: (id) => { runId = id; } }, () => {}, deps);
    await waitFor(() => entered && runId);
    await runner.cancelReskinRun(runId, deps);
    uploading.open();
    const record = await running;
    assert(record.status === 'cancelled', record.status);
    assert(deps.calls.start === 0, `start ${deps.calls.start}`);
  });
  await check('cancelWhileSubmittingCancelsOnHost', async () => {
    const deps = fakeDeps((receipt) => (receipt.cancelledByUser ? { status: 'cancelled' } : { status: 'generating' }));
    const submitting = gate(); const realStart = deps.start; let entered = false;
    deps.start = async (request) => { entered = true; await submitting.promise; return realStart(request); };
    const realCancel = deps.cancel; const cancelledExisting = [];
    deps.cancel = async (operationId, projectId) => { const result = await realCancel(operationId, projectId); cancelledExisting.push(Boolean(result)); return result; };
    let runId = '';
    const running = startRun({ template: template('205张让'), reference, userPrompt: '', choice: gptChoice, fake: false, onRunId: (id) => { runId = id; } }, () => {}, deps);
    await waitFor(() => entered && runId);
    await runner.cancelReskinRun(runId, deps); // the Host has not created the request yet
    submitting.open();
    const record = await running;
    assert(record.status === 'cancelled', record.status);
    assert(cancelledExisting.includes(true), `a cancel reached the created request (${cancelledExisting})`);
  });
  await check('failedIsNotResent', async () => {
    const deps = fakeDeps(() => ({ status: 'failed', errorCode: 'WORKFLOW_PROVIDER_FAILED' }));
    const record = await startRun({ template: template('205张让'), reference, userPrompt: '', choice: gptChoice, fake: false }, () => {}, deps);
    assert(record.status === 'failed' && record.errorCode === 'WORKFLOW_PROVIDER_FAILED', `${record.status} ${record.errorCode}`);
    await runner.resumePendingRuns(deps);
    assert(deps.calls.start === 1, `start ${deps.calls.start}`);
  });
  await check('unknownIsNotResent', async () => {
    const deps = fakeDeps(() => ({ status: 'unknown', errorCode: 'WORKFLOW_RESTART_OUTCOME_UNKNOWN' }));
    const record = await startRun({ template: template('205张让'), reference, userPrompt: '', choice: gptChoice, fake: false }, () => {}, deps);
    assert(record.status === 'unknown', record.status);
    await runner.resumePendingRuns(deps);
    assert(deps.calls.start === 1, `start ${deps.calls.start}`);
  });
  await check('cancelStopsRemainingSheets', async () => {
    const deps = fakeDeps((receipt) => (receipt.cancelledByUser ? { status: 'cancelled' } : { status: 'generating' }));
    const running = startRun({ template: template('505魔神马超'), reference, userPrompt: '', choice: gptChoice, fake: false }, () => {}, deps);
    for (let i = 0; i < 400 && deps.calls.start === 0; i += 1) await sleep(25);
    const runId = (await listRuns()).find((run) => run.templateId === '505魔神马超' && run.status === 'generating')?.runId;
    assert(runId, 'run is generating');
    await runner.cancelReskinRun(runId, deps);
    const record = await running;
    assert(record.status === 'cancelled', record.status);
    assert(deps.calls.cancel === 1 && deps.calls.start === 1, `cancel ${deps.calls.cancel} start ${deps.calls.start}`);
  });
  await check('normalizeReference', async () => {
    const canvas = new OffscreenCanvas(6000, 6000); const ctx = canvas.getContext('2d'); ctx.fillStyle = '#336699'; ctx.fillRect(0, 0, 6000, 6000);
    const big = await runner.normalizeReferenceImage(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 }));
    const bigPixels = decodeBrowserRgbaPng(new Uint8Array(await big.arrayBuffer()));
    assert(big.type === 'image/png' && Math.max(bigPixels.width, bigPixels.height) === 2048, `big ${bigPixels.width}x${bigPixels.height}`);
    let code = '';
    try { await runner.normalizeReferenceImage(new Blob([new Uint8Array(21 * 1024 * 1024)], { type: 'image/png' })); } catch (error) { code = error.message; }
    assert(code === 'RESKIN_REFERENCE_TOO_LARGE', `code ${code}`);
    const small = decodeBrowserRgbaPng(new Uint8Array(await (await runner.normalizeReferenceImage(pngBlob(1024, 1024, () => [1, 2, 3, 255]))).arrayBuffer()));
    assert(small.width === 1024 && small.height === 1024, 'small unchanged');
  });
  await check('nonGptModelRejected', async () => {
    const deps = fakeDeps(() => ({ status: 'complete' }));
    let code = '';
    try { await startRun({ template: template('205张让'), reference, userPrompt: '', choice: { ...gptChoice, remoteModelId: 'flux-pro' }, fake: false }, () => {}, deps); } catch (error) { code = error.message; }
    assert(code === 'RESKIN_MODEL_UNSUPPORTED', `code ${code}`);
    assert(deps.calls.start === 0, 'no request sent');
  });

  const frame = new Frame(frameHost);
  // ---- weapon follows the reference image ----
  const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  /** Fake service where sheets come back as plain background and weapon canvases with a solid weapon block. */
  const weaponDeps = ({ weaponStatus = null, weaponFill = 0.4, weaponStartError = null, weaponEdge = false, weaponGarbage = false } = {}) => {
    const done = { status: 'complete', outputs: [{ outputIndex: 0, acknowledged: false, available: true }] };
    const deps = fakeDeps((receipt, calls) => (receipt.request.outputKind === 'reskin-weapon' && weaponStatus ? weaponStatus(receipt, calls) : done));
    deps.receive = async (receipt, save) => {
      deps.calls.receive += 1;
      const [w, h] = receipt.request.parameters.size.split('x').map(Number), rgb = hexRgb(receipt.request.parameters.backgroundColor);
      const inset = receipt.request.outputKind !== 'reskin-weapon' ? Infinity : weaponFill >= 1 ? 2 : Math.round(Math.min(w, h) * (1 - weaponFill) / 2);
      const right = weaponEdge ? w : w - inset; // weaponEdge: the weapon runs off the canvas's right edge
      const blob = weaponGarbage && receipt.request.outputKind === 'reskin-weapon' ? new Blob(['not an image'], { type: 'image/png' })
        : pngBlob(w, h, (x, y) => (x >= inset && y >= inset && x < right && y < h - inset ? [200, 40, 160, 255] : [...rgb, 255]));
      await save({ request: receipt.request, generationId: receipt.generationId, outputIndex: 0, sha256: '', width: w, height: h, blob });
    };
    if (weaponStartError) { const realStart = deps.start; deps.start = async (request) => { if (request.outputKind === 'reskin-weapon') { deps.calls.start += 1; throw weaponStartError; } return realStart(request); }; }
    return deps;
  };
  const zipOf = async (runId) => unzipSync(new Uint8Array(await (await runner.exportReskinRunZip(runId)).arrayBuffer()));
  const templateFile = async (id, rel) => new Uint8Array(await (await fetch(template(id).files.find((f) => f.relativePath === rel).url)).arrayBuffer());
  const { loadTemplateRuntime } = await import('/src/modules/template-index/staticTemplateRepository.ts');
  const plays = async (id, runtime) => { const t = template(id); const loaded = await loadTemplateRuntime(t, t.runtimeSets[0].runtimeSetId, undefined, runtime); loaded.dispose(); };
  /** True when a run's skeleton is the template's except for how its head (and `more`) is shown: heads always take their own outline. */
  const HEAD_OF = { '205张让': 'tou', '216火攻兵1': 'daiji', '506魔神张角': 'bu_0', '6014蔡文姬': 'tou' };
  const onlyHeadDiffers = async (bytes, id, rel, more = []) => {
    const { readSkel, refString } = await import('/src/modules/reskin/skel/codec.ts');
    const shown = (data) => { const doc = readSkel(new Uint8Array(data)); return JSON.stringify([doc.bones, doc.slots, doc.skins.flatMap((skin) => skin.slots.flatMap((group) => group.entries.filter((entry) => ![HEAD_OF[id], ...more].includes(refString(doc, entry.attachment.path ?? 0) ?? refString(doc, entry.attachment.name) ?? refString(doc, entry.key))).map((entry) => [group.slot, entry])))]); };
    return shown(bytes) === shown(await templateFile(id, rel));
  };
  const SKEL_205 = 'export/enemy_0205.skel.bytes', SKEL_216 = 'export/enemy_0216.skel.bytes', SKEL_506 = 'export/enemy_boss_0506.skel.bytes';
  let weaponRunId = '', plainRunId = '';
  await check('defaultWeaponKeptWithoutReference', async () => {
    for (const partMode of ['template', 'free']) {
      const record = await startRun({ template: template('506魔神张角'), reference, userPrompt: '', choice: null, fake: true, partMode }, () => {});
      assert(record.requests.every((r) => r.kind === 'sheet'), `${partMode}: no weapon request`);
      assert(!record.requests.some((r) => r.plan.slots.some((s) => s.regionName === '00z_4')), `${partMode}: weapon omitted from sheets`);
      assert(!('00z_4' in record.picks), `${partMode}: weapon stays on ORIGINAL_VERSION`);
      const view = await runner.loadReskinRunView(record.runId);
      const weaponPart = view.parts.find((part) => part.regionName === '00z_4');
      assert(weaponPart && weaponPart.current === -1 && JSON.stringify(weaponPart.versions) === '[-1]', `${partMode}: weapon still listed as 原版`);
      if (partMode === 'template') {
        assert(await onlyHeadDiffers(view.runtime.skeleton, '506魔神张角', SKEL_506), 'template weapon skeleton untouched');
        const recolor = await runner.repaintReskinParts(record.runId, { regions: ['00z_4'], note: '改成金色', choice: null }, () => {});
        assert(!recolor.errorCode && recolor.record.requests.at(-1).kind === 'repaint', 'repaint without reference stays template-locked');
        const reshape = await runner.repaintReskinParts(record.runId, { regions: ['00z_4'], note: '', choice: null, reference: weaponPicture }, () => {});
        assert(!reshape.errorCode && reshape.record.requests.at(-1).kind === 'weapon', 'repaint with reference reshapes rigid weapon');
      }
    }
    // Protected non-rigid mesh weapon (205张让): repainting with a weapon reference stays `repaint` (mesh_preserving_repaint)!
    const meshRecord = await startRun({ template: template('205张让'), reference, userPrompt: '', choice: null, fake: true, partMode: 'template' }, () => {});
    const meshRepaint = await runner.repaintReskinParts(meshRecord.runId, { regions: ['fuchen1'], note: '', choice: null, reference: weaponPicture }, () => {});
    assert(!meshRepaint.errorCode && meshRepaint.record.requests.at(-1).kind === 'repaint', 'non-rigid mesh weapon repaint preserves original mesh');
    const meshView = await runner.loadReskinRunView(meshRecord.runId);
    assert(await onlyHeadDiffers(meshView.runtime.skeleton, '205张让', SKEL_205), '205张让 mesh & deform timelines preserved untouched');
  });
  await check('weaponFakeRun205', async () => {
    const record = await startRun({ template: template('506魔神张角'), reference, weaponReference: weaponPicture, userPrompt: '', choice: null, fake: true }, () => {});
    assert(JSON.stringify(record.requests.map((r) => r.kind)) === JSON.stringify(['sheet', 'weapon']), `kinds ${record.requests.map((r) => r.kind)}`);
    assert(record.status === 'waiting' && record.checkpoint === 'generated', `${record.status}/${record.checkpoint}`);
    assert(record.picks['00z_4'] === 1, `weapon pick ${record.picks['00z_4']}`);
    // The weapon canvas sent to the model shows no weapon: nothing on it is far enough from the background to be cut out.
    const { decodePng } = await import('/src/modules/reskin/templateFiles.ts');
    const sentCanvas = decodePng(new Uint8Array(await (await storage.getBlob(storage.blobKey.sheet(record.runId, 1))).arrayBuffer()));
    const canvasBackground = hexRgb(record.requests[1].plan.backgroundColor);
    let farPixels = 0;
    for (let i = 0; i < sentCanvas.rgba.length; i += 4) if (Math.max(...[0, 1, 2].map((c) => Math.abs(sentCanvas.rgba[i + c] - canvasBackground[c]))) >= 48) farPixels += 1;
    assert(farPixels === 0, `weapon canvas shows ${farPixels} pixels of an object`);
    const weaponPlan = record.requests[1].plan, [weaponSlot] = weaponPlan.slots;
    assert(weaponSlot.x >= 0 && weaponSlot.y >= 0 && weaponSlot.x + weaponSlot.width <= weaponPlan.width && weaponSlot.y + weaponSlot.height <= weaponPlan.height, `weapon canvas placed around the grip: ${JSON.stringify(weaponSlot)} on ${weaponPlan.width}x${weaponPlan.height}`);
    const view = await runner.loadReskinRunView(record.runId);
    assert(view.runtime?.skeleton && view.runtime.atlasText, 'view plays a rewritten skeleton');
    await plays('506魔神张角', view.runtime);
    const zip = await zipOf(record.runId);
    assert(!same(zip['enemy_boss_0506.skel.bytes'], await templateFile('506魔神张角', SKEL_506)), 'downloaded skeleton rewritten');
    weaponRunId = record.runId;
  });
  await check('currentSheetShowsNewShapeWeapon', async () => {
    // ② 当前结果 lays the picked versions out like the sheet: a new-shape weapon is drawn there too (fitted to its slot), not the template's.
    assert(weaponRunId, 'needs weaponFakeRun205');
    const { decodePng } = await import('/src/modules/reskin/templateFiles.ts');
    const record = await storage.getRun(weaponRunId);
    assert(record.picks['00z_4'] === 1, 'the new-shape weapon is picked');
    const view = await runner.loadReskinRunView(weaponRunId);
    const sheet = record.requests.findIndex((r) => r.kind === 'sheet'), slot = record.requests[sheet].plan.slots.find((entry) => entry.regionName === '00z_4');
    const [original, current] = [decodePng(new Uint8Array(await view.sheets[0].original.arrayBuffer())), decodePng(new Uint8Array(await view.sheets[0].current.arrayBuffer()))];
    let changed = 0;
    for (let y = slot.y; y < slot.y + slot.height; y += 1) for (let x = slot.x; x < slot.x + slot.width; x += 1) { const i = (y * original.width + x) * 4; if (Math.max(...[0, 1, 2].map((c) => Math.abs(original.rgba[i + c] - current.rgba[i + c]))) > 24) changed += 1; }
    assert(changed > slot.width * slot.height * 0.05, `the weapon slot of 当前结果 still shows the template weapon (${changed} pixels changed)`);
  });
  /** The new weapon's attachment in a run's stored (rewritten) skeleton. */
  const weaponAttachmentOf = async (runId) => {
    const { readSkel, refString } = await import('/src/modules/reskin/skel/codec.ts');
    const { RESKIN_PRESETS } = await import('/src/modules/reskin/core/presets.generated.ts');
    const use = RESKIN_PRESETS['506魔神张角'].weapon.target.uses[0];
    const doc = readSkel(new Uint8Array(await (await storage.getBlob(storage.blobKey.skeleton(runId))).arrayBuffer()));
    return doc.skins[use.skin].slots.find((group) => group.slot === use.slot).entries.find((entry) => refString(doc, entry.key) === use.attachment).attachment;
  };
  /** What the new weapon's place should be, worked out apart from the runner. */
  const weaponFacts = async (bySpan = true) => {
    const { readSkel } = await import('/src/modules/reskin/skel/codec.ts');
    const { weaponGrip, weaponImageAffine, weaponRegions } = await import('/src/modules/reskin/core/weaponSkeleton.ts');
    const { weaponFitter, weaponSpan } = await import('/src/modules/reskin/core/weaponImage.ts');
    const { decodePng, loadTemplateForReskin } = await import('/src/modules/reskin/templateFiles.ts');
    const { RESKIN_PRESETS } = await import('/src/modules/reskin/core/presets.generated.ts');
    const record = await storage.getRun(weaponRunId), placement = record.requests[1].weapon.placement, target = RESKIN_PRESETS['506魔神张角'].weapon.target;
    const original = (await loadTemplateForReskin(template('506魔神张角'))).originals.get('00z_4'), doc = readSkel(await templateFile('506魔神张角', SKEL_506));
    const image = decodePng(new Uint8Array(await (await storage.getBlob(storage.blobKey.version(weaponRunId, 1, '00z_4'))).arrayBuffer())), grip = weaponGrip(doc, target, original);
    const fit = weaponFitter({ original, image, placement, grip, bySpan });
    return { placement, original, image, grip, fit, span: weaponSpan, affine: weaponImageAffine(doc, target.uses[0], original), regionAt: (size, turn) => { const at = fit(size, turn); return weaponRegions(doc, target, original, at.placement, at.turn)[0]; } };
  };
  const sameRegion = (now, expected) => ['x', 'y', 'width', 'height'].every((key) => Math.abs(now[key] - expected[key]) < 0.1) && Math.abs(((now.rotation - expected.rotation + 540) % 360) - 180) < 0.05;
  const regionText = ({ x, y, rotation, width, height }) => [x, y, rotation, width, height].map((value) => value.toFixed(1)).join(' ');
  await check('newWeaponMatchesTemplateSize', async () => {
    assert(weaponRunId, 'needs weaponFakeRun205');
    const { placement, original, image, span, fit } = await weaponFacts(), attachment = await weaponAttachmentOf(weaponRunId);
    const size = span(image, fit(100, 0).placement), wanted = span(original, { width: original.width, height: original.height, offsetX: 0, offsetY: 0 });
    assert(Math.abs(size / wanted - 1) < 0.01, `as big as the template's altogether: ${size} for ${wanted}`);
    assert(Math.abs(attachment.width / placement.width - 1) > 0.02, 'the offline weapon is longer than the template\'s, so it must be rescaled');
    assert(Math.abs(attachment.width - fit(100, 0).placement.width) < 0.5, `width ${attachment.width}`);
  });
  await check('newWeaponIsHeldAtTheGrip', async () => {
    // The run snaps the new weapon to the grip before sizing it: its attachment sits where snap → scale puts it.
    assert(weaponRunId, 'needs weaponFakeRun205');
    const { regionAt } = await weaponFacts(), attachment = await weaponAttachmentOf(weaponRunId), record = await storage.getRun(weaponRunId);
    assert((record.weaponLength ?? 100) === 100 && !record.weaponTurn, `size ${record.weaponLength} turn ${record.weaponTurn}`);
    assert(sameRegion(attachment, regionAt(100, 0)), `attachment at ${regionText(attachment)}, expected ${regionText(regionAt(100, 0))}`);
  });
  await check('weaponSizeScales', async () => {
    assert(weaponRunId, 'needs weaponFakeRun205');
    const before = await weaponAttachmentOf(weaponRunId);
    let record = await runner.setReskinWeapon(weaponRunId, { size: 150 });
    assert(record.weaponLength === 150 && record.weaponTurn === undefined, `stored ${record.weaponLength} ${record.weaponTurn}`);
    const after = await weaponAttachmentOf(weaponRunId);
    assert(Math.abs(after.width / before.width - 1.5) < 0.01 && Math.abs(after.height / before.height - 1.5) < 0.01, `${after.width}×${after.height} vs ${before.width}×${before.height}`);
    record = await runner.setReskinWeapon(weaponRunId, { size: 460 });
    assert(record.weaponLength === 300, `460 stored as ${record.weaponLength}`);
    record = await runner.setReskinWeapon(weaponRunId, { size: 3 });
    assert(record.weaponLength === 30, `3 stored as ${record.weaponLength}`);
    await runner.setReskinWeapon(weaponRunId, { size: 100 });
  });
  await check('weaponTurnsAboutTheGrip', async () => {
    assert(weaponRunId, 'needs weaponFakeRun205');
    const { regionAt, affine: [a, b, c, d, e, f], grip } = await weaponFacts(), before = await weaponAttachmentOf(weaponRunId), page = await (await storage.getBlob(storage.blobKey.page(weaponRunId))).arrayBuffer();
    let record = await runner.setReskinWeapon(weaponRunId, { turn: 47 });
    assert(record.weaponTurn === 45 && record.weaponLength === 100, `stored ${record.weaponTurn} ${record.weaponLength}`);
    const after = await weaponAttachmentOf(weaponRunId), hold = [a * grip.x + b * grip.y + c, d * grip.x + e * grip.y + f], far = (at) => Math.hypot(at.x - hold[0], at.y - hold[1]);
    assert(sameRegion(after, regionAt(100, 45)), `attachment at ${regionText(after)}, expected ${regionText(regionAt(100, 45))}`);
    assert(Math.abs(after.rotation - before.rotation + 45) < 0.05 && Math.abs(far(after) - far(before)) < 0.1 && Math.abs(after.width - before.width) < 0.01, `${regionText(before)} → ${regionText(after)}`);
    assert(same(new Uint8Array(page), new Uint8Array(await (await storage.getBlob(storage.blobKey.page(weaponRunId))).arrayBuffer())), 'the pictures stay as they are');
    const [place] = (await runner.weaponPlacesOf(weaponRunId))(100, 45);
    assert(sameRegion(after, place), `the moving preview shows ${regionText(place)}`);
    const manifest = JSON.parse(new TextDecoder().decode(unzipSync(new Uint8Array(await (await runner.exportReskinRunZip(weaponRunId)).arrayBuffer()))['manifest.json']));
    assert(manifest.weaponTurn === 45, `manifest ${manifest.weaponTurn}`);
    record = await runner.setReskinWeapon(weaponRunId, { turn: -400 });
    assert(record.weaponTurn === -180, `-400 stored as ${record.weaponTurn}`);
    await runner.setReskinWeapon(weaponRunId, { turn: 0 });
    assert(sameRegion(await weaponAttachmentOf(weaponRunId), before), 'and back');
  });
  await check('enlargedWeaponIsCutFiner', async () => {
    assert(weaponRunId, 'needs weaponFakeRun205');
    const { parseAtlasText } = await import('/src/modules/reskin/core/atlasWrite.ts'), { image, fit } = await weaponFacts(), { plan } = (await storage.getRun(weaponRunId)).requests[1];
    const packed = async () => parseAtlasText(await (await storage.getBlob(storage.blobKey.atlas(weaponRunId))).text()).pages.flatMap((page) => page.regions).find((region) => region.name === '00z_4');
    // The output has twice the template's pixels.
    assert((await packed()).packedWidth === 2 * image.width, 'at its own size: the stored picture, sharp');
    await runner.setReskinWeapon(weaponRunId, { size: 250 });
    const scale = fit(250, 0).placement.width / image.width, now = await packed();
    assert(scale > 1.2, `shown ${scale.toFixed(2)}× as large`);
    assert(now.packedWidth >= 2 * image.width * Math.min(plan.scale, scale) * 0.98, `${now.packedWidth} px for ${(image.width * scale).toFixed(0)} on screen`);
    assert(Math.abs((await weaponAttachmentOf(weaponRunId)).width - image.width * scale) < 0.5, 'its place is the same');
    await runner.setReskinWeapon(weaponRunId, { size: 100 });
    assert((await packed()).packedWidth === 2 * image.width, 'and back');
  });
  await check('olderRunsKeepTheirWeaponSize', async () => {
    assert(weaponRunId, 'needs weaponFakeRun205');
    const record = await storage.getRun(weaponRunId);
    assert(record.weaponBySpan === true, 'new runs compare the whole weapons');
    delete record.weaponBySpan; await storage.saveRun(record);
    try {
      await runner.setReskinWeapon(weaponRunId, { size: 100 });
      const now = await weaponAttachmentOf(weaponRunId), { regionAt } = await weaponFacts(false), { regionAt: newer } = await weaponFacts(true);
      assert(sameRegion(now, regionAt(100, 0)) && !sameRegion(now, newer(100, 0)), `${regionText(now)}, by the line ${regionText(regionAt(100, 0))}, whole ${regionText(newer(100, 0))}`);
    } finally { await storage.saveRun({ ...(await storage.getRun(weaponRunId)), weaponBySpan: true }); await runner.setReskinWeapon(weaponRunId, { size: 100 }); }
  });
  await check('switchingWeaponVersionRestoresTemplateSkeleton', async () => {
    assert(weaponRunId, 'needs weaponFakeRun205');
    await runner.chooseReskinPartVersion(weaponRunId, '00z_4', 0);
    let view = await runner.loadReskinRunView(weaponRunId);
    assert(await onlyHeadDiffers(view.runtime.skeleton, '506魔神张角', SKEL_506), 'the sheet version has the template weapon\'s shape');
    assert(await onlyHeadDiffers((await zipOf(weaponRunId))['enemy_boss_0506.skel.bytes'], '506魔神张角', SKEL_506), 'in the download too');
    await runner.chooseReskinPartVersion(weaponRunId, '00z_4', 1);
    view = await runner.loadReskinRunView(weaponRunId);
    assert(!(await onlyHeadDiffers(view.runtime.skeleton, '506魔神张角', SKEL_506)), 'new shape again');
  });
  await check('multiPartTemplateSkipsWeapon', async () => {
    const record = await startRun({ template: template('216火攻兵1'), reference, userPrompt: '', choice: null, fake: true }, () => {});
    assert(record.requests.every((r) => r.kind === 'sheet'), 'no weapon request');
    assert(await onlyHeadDiffers((await zipOf(record.runId))['enemy_0216.skel.bytes'], '216火攻兵1', SKEL_216), 'nothing but the head differs');
    plainRunId = record.runId;
  });
  await check('weaponFailureFallsBack', async () => {
    const deps = weaponDeps({ weaponStartError: Object.assign(new Error('WORKFLOW_PROVIDER_FAILED'), { outcomeKnown: true }) });
    const record = await startRun({ template: template('506魔神张角'), reference, weaponReference: weaponPicture, userPrompt: '', choice: gptChoice, fake: false }, () => {}, deps);
    assert(record.status === 'waiting' && record.checkpoint === 'generated', `${record.status}/${record.checkpoint} ${record.errorCode}`);
    assert(record.requests[1].kind === 'weapon' && record.requests[1].status === 'failed', `weapon ${record.requests[1].status}`);
    assert(record.picks['00z_4'] === 0, `sheet version kept (${record.picks['00z_4']})`);
    const view = await runner.loadReskinRunView(record.runId);
    assert(await onlyHeadDiffers(view.runtime.skeleton, '506魔神张角', SKEL_506), 'the template weapon\'s shape');
  });
  await check('cancelDuringWeaponKeepsTheSheets', async () => {
    const deps = weaponDeps({ weaponStatus: (receipt) => (receipt.cancelledByUser ? { status: 'cancelled' } : { status: 'generating' }) });
    let runId = '';
    const running = startRun({ template: template('506魔神张角'), reference, weaponReference: weaponPicture, userPrompt: '', choice: gptChoice, fake: false, onRunId: (id) => { runId = id; } }, () => {}, deps);
    await waitFor(() => runId && deps.calls.start === 2);
    await runner.cancelReskinRun(runId, deps);
    const record = await running;
    // The parts sheet was paid for: the run goes on with the weapon as that sheet has it.
    assert(record.status === 'waiting' && record.checkpoint === 'generated' && record.requests[1].status === 'cancelled' && record.picks['00z_4'] === 0, `${record.status}/${record.checkpoint} weapon ${record.requests[1].status}`);
    assert(deps.calls.cancel >= 1, `cancel ${deps.calls.cancel}`);
  });
  await check('repaintWeaponSendsWeaponRequest', async () => {
    const deps = { ...runner.defaultReskinDeps, pollMs: 50 };
    const record = await startRun({ template: template('506魔神张角'), reference, weaponReference: weaponPicture, userPrompt: '', choice: gptChoice, fake: false }, () => {}, deps);
    const before = (await providerCalls()).length;
    const outcome = await runner.repaintReskinParts(record.runId, { regions: ['00z_4', 'bu_0'], note: '', choice: gptChoice }, () => {}, deps);
    assert(outcome.errorCode === null, `repaint ${outcome.errorCode} ${outcome.failedRegions}`);
    const calls = (await providerCalls()).slice(before);
    assert(JSON.stringify(calls.map((c) => c.outputKind).sort()) === JSON.stringify(['reskin-sheet', 'reskin-weapon']), `calls ${calls.map((c) => c.outputKind)}`);
    const added = outcome.record.requests.slice(2);
    const sheet = added.find((r) => r.kind === 'repaint'), weapon = added.find((r) => r.kind === 'weapon');
    assert(sheet && weapon, `kinds ${added.map((r) => r.kind)}`);
    assert(!sheet.plan.slots.some((s) => s.regionName === '00z_4') && sheet.plan.slots.some((s) => s.regionName === 'bu_0'), 'weapon not on the sheet');
    assert(JSON.stringify(weapon.plan.slots.map((s) => s.regionName)) === JSON.stringify(['00z_4']), 'only the weapon in the weapon request');
    assert(outcome.record.picks['00z_4'] === 2 + added.indexOf(weapon), `new weapon picked (${outcome.record.picks['00z_4']})`);
    const undone = await runner.undoReskinRepaint(record.runId);
    assert(undone.picks['00z_4'] === 1 && undone.picks.bu_0 === 0, `undo ${undone.picks['00z_4']}/${undone.picks.bu_0}`);
  });
  await check('twoPageRunPlaysAndDownloads', async () => {
    const deps = weaponDeps({ weaponFill: 1 });
    const record = await startRun({ template: template('506魔神张角'), reference, weaponReference: weaponPicture, userPrompt: '', choice: gptChoice, fake: false }, () => {}, deps);
    assert(record.picks['00z_4'] === 1, `weapon pick ${record.picks['00z_4']} ${record.requests[1].status}`);
    assert(await storage.getBlob(storage.blobKey.pageAt(record.runId, 1)), 'second page stored');
    const view = await runner.loadReskinRunView(record.runId);
    assert(Object.keys(view.runtime.pages).length === 2, `pages ${Object.keys(view.runtime.pages)}`);
    await plays('506魔神张角', view.runtime);
    const zip = await zipOf(record.runId);
    assert(zip['enemy_boss_0506.png'] && zip['enemy_boss_0506_2.png'], 'both pages downloaded');
    assert(new TextDecoder().decode(zip['enemy_boss_0506.atlas.txt']).includes('\nenemy_boss_0506_2.png\n'), 'atlas declares page 2');
  });
  await check('croppedWeaponIsMarkedSuspect', async () => {
    const record = await startRun({ template: template('506魔神张角'), reference, weaponReference: weaponPicture, userPrompt: '', choice: gptChoice, fake: false }, () => {}, weaponDeps({ weaponEdge: true }));
    assert(record.picks['00z_4'] === 1, `weapon pick ${record.picks['00z_4']} ${record.requests[1].status}`);
    assert(record.warnings.includes('weapon-cropped'), `warnings ${record.warnings}`);
    const view = await runner.loadReskinRunView(record.runId);
    assert(view.parts.find((part) => part.regionName === '00z_4').suspect === true, 'the cropped weapon is a suspect part, so 「可能画错的」 selects it');
  });
  await check('unreadableWeaponResultFallsBack', async () => {
    const record = await startRun({ template: template('506魔神张角'), reference, weaponReference: weaponPicture, userPrompt: '', choice: gptChoice, fake: false }, () => {}, weaponDeps({ weaponGarbage: true }));
    assert(record.status === 'waiting' && record.checkpoint === 'generated' && !record.errorCode, `${record.status}/${record.checkpoint}/${record.errorCode}`);
    assert(record.requests[1].status === 'failed', `weapon request ${record.requests[1].status}`);
    assert(record.picks['00z_4'] === 0, `weapon pick ${record.picks['00z_4']}`);
  });
  await check('weaponOutputErrorFallsBack', async () => {
    const record = await startRun({ template: template('506魔神张角'), reference, weaponReference: weaponPicture, userPrompt: '', choice: gptChoice, fake: false }, () => {}, weaponDeps());
    assert(record.picks['00z_4'] === 1, `weapon pick ${record.picks['00z_4']}`);
    // A weapon image no atlas page can hold, read by a fresh runner module (nothing cached there).
    await storage.putBlob(storage.blobKey.version(record.runId, 1, '00z_4'), pngBlob(2100, 8, () => [200, 40, 160, 255]));
    await frame.goto('/reskin-smoke');
    const fresh = await frame.import('/src/modules/reskin/runner.ts');
    await fresh.chooseReskinPartVersion(record.runId, '00z_4', 0);
    const after = await fresh.chooseReskinPartVersion(record.runId, '00z_4', 1);
    assert(after.picks['00z_4'] === 0 && after.requests[1].status === 'failed', `pick ${after.picks['00z_4']}, weapon request ${after.requests[1].status}`);
    assert(await onlyHeadDiffers(await (await storage.getBlob(storage.blobKey.skeleton(record.runId))).arrayBuffer(), '506魔神张角', SKEL_506), 'the template weapon\'s shape is used');
  });
  await check('weaponResumeSendsNothingNew', async () => {
    await frame.goto('/reskin-smoke');
    const blobOf = (bytes) => new frame.win.Blob([bytes], { type: 'image/png' });
    const runId = await (async () => {
      const r = await frame.import('/src/modules/reskin/runner.ts'); const s = await frame.import('/src/modules/reskin/storage.ts');
      const pending = new Map();
      const deps = {
        pollMs: 20,
        prepare: async (input) => ({ operationId: `op-${crypto.randomUUID()}`, projectId: input.projectId, outputKind: input.outputKind, parameters: input.parameters, finalPrompt: 'p' }),
        start: async (request) => { pending.set(request.operationId, request); return {}; },
        get: (operationId, projectId) => (pending.get(operationId)?.outputKind === 'reskin-weapon' ? new Promise(() => {}) : Promise.resolve({ generationId: operationId, projectId, status: 'complete', providerIssued: true, outputs: [{ outputIndex: 0, acknowledged: false, available: true }], errorCode: null, request: pending.get(operationId) })),
        receive: async (receipt, save) => { const [w, h] = receipt.request.parameters.size.split('x').map(Number); const rgb = hexRgb(receipt.request.parameters.backgroundColor); await save({ request: receipt.request, generationId: receipt.generationId, outputIndex: 0, sha256: '', width: w, height: h, blob: blobOf(pngBytes(w, h, () => [...rgb, 255])) }); },
        cancel: async () => {},
      };
      const prepared = await r.prepareReskinRun({ template: template('506魔神张角'), reference: blobOf(pngBytes(256, 256, () => [200, 200, 200, 200])), weaponReference: blobOf(weaponPng), userPrompt: '', choice: gptChoice, fake: false });
      void r.generateReskinRun(prepared.runId, gptChoice, () => {}, deps);
      return until(async () => ((await s.listRuns()).find((run) => run.runId === prepared.runId && run.requests[1]?.status === 'sent'))?.runId, 15_000, 'weapon request sent');
    })();
    await frame.reload();
    const r = await frame.import('/src/modules/reskin/runner.ts');
    const calls = { prepare: 0, start: 0 };
    const plan = (await storage.getRun(runId)).requests[1].plan, rgb = hexRgb(plan.backgroundColor);
    const weaponPng = pngBytes(plan.width, plan.height, (x, y) => (x >= 300 && y >= 200 && x < plan.width - 300 && y < plan.height - 200 ? [200, 40, 160, 255] : [...rgb, 255]));
    const deps = { pollMs: 20, prepare: async () => { calls.prepare += 1; throw new Error('must not prepare'); }, start: async () => { calls.start += 1; },
      get: async (operationId, projectId) => ({ generationId: operationId, projectId, status: 'complete', providerIssued: true, outputs: [{ outputIndex: 0, acknowledged: false, available: true }], errorCode: null, request: {} }),
      receive: async (receipt, save) => { await save({ request: receipt.request, generationId: receipt.generationId, outputIndex: 0, sha256: '', width: plan.width, height: plan.height, blob: blobOf(weaponPng) }); },
      cancel: async () => {} };
    await r.resumePendingRuns(deps);
    const run = await storage.getRun(runId);
    assert(calls.prepare === 0 && calls.start === 0, `sent again: ${JSON.stringify(calls)}`);
    assert(run.requests[1].status === 'received' && run.picks['00z_4'] === 1, `weapon ${run.requests[1].status} pick ${run.picks['00z_4']}`);
    assert(run.status === 'waiting' && run.checkpoint === 'generated', `${run.status}/${run.checkpoint}`);
  });
  // ---- design sheet and weapon picture ----
  /** Records the reference roles (and image hashes) each request sent, in order. */
  const recording = (deps) => {
    const sent = []; const prepare = deps.prepare;
    deps.prepare = async (input) => { sent.push([input.outputKind, input.references.map((ref) => ref.roles[0]), input.references.map((ref) => ref.sha256)]); return prepare(input); };
    deps.sent = sent; return deps;
  };
  const rolesOf = (deps, kind) => deps.sent.filter(([k]) => k === kind).map(([, roles]) => roles.join(','));
  const expectRoles = (deps, kind, list) => assert(JSON.stringify(rolesOf(deps, kind)) === JSON.stringify(list), `${kind}: ${JSON.stringify(rolesOf(deps, kind))}`);
  const designRun = async (input, deps) => {
    const prepared = await runner.prepareReskinRun({ ...input, design: true });
    return runner.generateDesign(prepared.runId, input.choice, () => {}, deps);
  };
  const real205 = { template: template('205张让'), reference, userPrompt: '', choice: gptChoice, fake: false };
  /** Design sheet approved, pose image drawn and approved: the parts sheets are laid out. */
  const approveDesignAndPose = async (runId, choice, deps) => {
    await runner.acceptDesign(runId);
    const drawn = await runner.drawPose(runId, '', choice, () => {}, deps);
    assert(drawn.checkpoint === 'pose' && !drawn.errorCode, `pose ${drawn.status}/${drawn.checkpoint}/${drawn.errorCode}`);
    return runner.acceptPose(runId);
  };
  let weaponPictureRunId = '';
  await check('designFakeFlow', async () => {
    const prepared = await runner.prepareReskinRun({ template: template('205张让'), reference, userPrompt: '', choice: null, fake: true, design: true });
    assert(prepared.status === 'waiting' && prepared.checkpoint === 'design' && JSON.stringify(prepared.requests.map((r) => r.kind)) === '["design"]', `${prepared.status}/${prepared.checkpoint} ${prepared.requests.map((r) => r.kind)}`);
    let record = await runner.generateDesign(prepared.runId, null, () => {});
    assert(record.requests[0].status === 'received' && record.checkpoint === 'design', `${record.requests[0].status}/${record.checkpoint}`);
    assert((await runner.loadReskinRunView(record.runId)).designSheet, 'the view shows the design sheet');
    record = await runner.redrawDesign(record.runId, '袖子更宽', null, () => {});
    assert(record.requests.length === 2 && record.requests[1].note === '袖子更宽' && record.requests[1].status === 'received', 'second design received');
    record = await runner.acceptDesign(record.runId);
    assert(record.design === 1 && record.checkpoint === 'pose' && record.requests.length === 2, `design ${record.design} at ${record.checkpoint}, ${record.requests.length} requests`);
  });
  await check('poseFakeFlow', async () => {
    const kinds = (run) => run.requests.map((r) => r.kind).join(',');
    const run = { template: template('205张让'), reference, userPrompt: '', choice: null, fake: true };
    let record = await designRun(run);
    record = await runner.acceptDesign(record.runId);
    let view = await runner.loadReskinRunView(record.runId);
    assert(view.poseTemplate && !view.poseImage && view.designSheet, 'the template picture to compare with, no pose image yet');
    record = await runner.drawPose(record.runId, '', null, () => {});
    assert(record.checkpoint === 'pose' && kinds(record) === 'design,pose' && record.requests[1].design === 0 && record.requests[1].status === 'received', `${record.checkpoint} ${kinds(record)}`);
    assert((await runner.loadReskinRunView(record.runId)).poseImage, 'the view shows the pose image');
    record = await runner.drawPose(record.runId, '再瘦一点', null, () => {});
    assert(record.requests[2].note === '再瘦一点', 'redrawn with the note');
    // Back to the design sheet and another one approved: the old pose image no longer counts.
    record = await runner.backToDesign(record.runId);
    assert(record.checkpoint === 'design', record.checkpoint);
    record = await runner.redrawDesign(record.runId, '', null, () => {});
    record = await runner.acceptDesign(record.runId);
    assert(record.design === 3 && !(await runner.loadReskinRunView(record.runId)).poseImage, `design ${record.design} starts without a pose image`);
    let refused = '';
    try { await runner.acceptPose(record.runId); } catch (error) { refused = error.message; }
    assert(refused === 'RESKIN_RUN_NOT_READY', `accepted an older design's pose image: ${refused}`);
    record = await runner.drawPose(record.runId, '', null, () => {});
    record = await runner.acceptPose(record.runId);
    assert(record.pose === 4 && record.checkpoint === 'sheets' && kinds(record) === 'design,pose,pose,design,pose,sheet', `pose ${record.pose} at ${record.checkpoint}: ${kinds(record)}`);
    // ① 返回: back to the pose image without losing anything paid for.
    record = await runner.backToPose(record.runId);
    assert(record.checkpoint === 'pose' && kinds(record) === 'design,pose,pose,design,pose', `${record.checkpoint}: ${kinds(record)}`);
    record = await runner.acceptPose(record.runId);
    record = await runner.generateReskinRun(record.runId, null, () => {});
    assert(record.checkpoint === 'generated' && record.picks.tou === 5, `${record.status}/${record.checkpoint} head version ${record.picks.tou}`);
  });
  await check('poseReferencesReachTheSheet', async () => {
    const deps = recording(weaponDeps());
    let record = await designRun(real205, deps);
    record = await approveDesignAndPose(record.runId, gptChoice, deps);
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    assert(record.checkpoint === 'generated', `${record.status}/${record.checkpoint}/${record.errorCode}`);
    const outcome = await runner.repaintReskinParts(record.runId, { regions: ['tou'], note: '', choice: gptChoice }, () => {}, deps);
    assert(!outcome.errorCode, `repaint ${outcome.errorCode}`);
    expectRoles(deps, 'reskin-design', ['reskin-target-character']);
    expectRoles(deps, 'reskin-pose', ['reskin-assembly-guide,reskin-design-sheet']);
    expectRoles(deps, 'reskin-sheet', ['reskin-parts-sheet,reskin-pose-image,reskin-design-sheet', 'reskin-parts-sheet,reskin-pose-image,reskin-design-sheet,reskin-style-anchor']);
    expectRoles(deps, 'reskin-weapon', []);
  });
  const real506 = { template: template('506魔神张角'), reference, userPrompt: '', choice: gptChoice, fake: false };
  await check('partReferenceReachesEachRequest', async () => {
    // One picture for the pieces being redrawn: the sheet request gets it as that, the weapon request as its weapon picture.
    const partPicture = pngBlob(300, 200, (x) => [x % 256, 120, 40, 255]);
    const deps = recording(weaponDeps());
    const record = await startRun(real506, () => {}, deps);
    const sent = deps.sent.length;
    let outcome = await runner.repaintReskinParts(record.runId, { regions: ['00z_4', 'bu_0'], note: '', choice: gptChoice, reference: partPicture }, () => {}, deps);
    assert(!outcome.errorCode, `repaint ${outcome.errorCode}`);
    const roles = (from) => deps.sent.slice(from).map(([kind, list]) => `${kind}:${list.join(',')}`).sort();
    assert(JSON.stringify(roles(sent)) === JSON.stringify(['reskin-sheet:reskin-parts-sheet,reskin-target-character,reskin-assembly-guide,reskin-part-reference', 'reskin-weapon:reskin-weapon-canvas,reskin-target-weapon,reskin-target-character,reskin-assembly-guide']), JSON.stringify(roles(sent)));
    // The character picture again: it is already in the request, so it is not sent twice (the Host refuses one picture in two roles).
    const again = deps.sent.length;
    outcome = await runner.repaintReskinParts(record.runId, { regions: ['00z_4', 'bu_0'], note: '', choice: gptChoice, reference }, () => {}, deps);
    assert(!outcome.errorCode, `repaint ${outcome.errorCode}`);
    assert(JSON.stringify(roles(again)) === JSON.stringify(['reskin-sheet:reskin-parts-sheet,reskin-target-character,reskin-assembly-guide,reskin-style-anchor', 'reskin-weapon:reskin-weapon-canvas,reskin-target-character,reskin-assembly-guide']), JSON.stringify(roles(again)));
  });
  await check('unreadablePartReferenceIsRefused', async () => {
    const record = await startRun({ ...real205, choice: null, fake: true }, () => {});
    let refused = '';
    try { await runner.repaintReskinParts(record.runId, { regions: ['tou'], note: '', choice: null, reference: new Blob(['x'], { type: 'image/png' }) }, () => {}); } catch (error) { refused = error.message; }
    assert(refused === 'RESKIN_PART_REFERENCE_UNREADABLE', `refused with ${refused}`);
    const after = await storage.getRun(record.runId);
    assert(after.requests.length === record.requests.length && after.status === 'waiting', 'nothing was added');
  });
  await check('weaponPictureSameAsCharacterIsDropped', async () => {
    const prepared = await runner.prepareReskinRun({ ...real506, choice: null, fake: true, weaponReference: reference });
    assert(!prepared.hasWeaponReference, 'the character picture given again as the weapon picture adds nothing');
  });
  await check('weaponReferenceWithoutDesign', async () => {
    const deps = recording(weaponDeps());
    const record = await startRun({ ...real506, weaponReference: weaponPicture }, () => {}, deps);
    assert(record.hasWeaponReference === true, 'weapon picture kept');
    expectRoles(deps, 'reskin-sheet', ['reskin-parts-sheet,reskin-target-character,reskin-assembly-guide']);
    expectRoles(deps, 'reskin-weapon', ['reskin-weapon-canvas,reskin-target-weapon,reskin-target-character,reskin-assembly-guide']);
    weaponPictureRunId = record.runId;
    // The weapon request's guide is not the sheet's: the template weapon is hidden in it.
    const sheetGuide = deps.sent.find(([k]) => k === 'reskin-sheet')[2][2], weaponGuide = deps.sent.find(([k]) => k === 'reskin-weapon')[2][3];
    assert(sheetGuide && weaponGuide && sheetGuide !== weaponGuide, 'weapon request sends its own guide');
  });
  await check('weaponReferenceWithDesign', async () => {
    const deps = recording(weaponDeps());
    let record = await designRun({ ...real506, weaponReference: weaponPicture }, deps);
    record = await approveDesignAndPose(record.runId, gptChoice, deps);
    await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    expectRoles(deps, 'reskin-design', ['reskin-target-character,reskin-target-weapon']);
    expectRoles(deps, 'reskin-weapon', ['reskin-weapon-canvas,reskin-target-weapon,reskin-design-sheet,reskin-assembly-guide']);
  });
  await check('weaponGuideHidesTemplateWeapon', async () => {
    assert(weaponPictureRunId, 'needs weaponReferenceWithoutDesign');
    const { decodePng } = await import('/src/modules/reskin/templateFiles.ts');
    const opaque = async (blob) => { const image = decodePng(new Uint8Array(await blob.arrayBuffer())); let count = 0; for (let i = 3; i < image.rgba.length; i += 4) if (image.rgba[i] > 128) count += 1; return count; };
    const guide = await storage.getBlob(storage.blobKey.guide(weaponPictureRunId)), bare = await storage.getBlob(storage.blobKey.guideNoWeapon(weaponPictureRunId));
    assert(guide && bare, 'both guides stored');
    const [withWeapon, without] = [await opaque(guide), await opaque(bare)];
    assert(without < withWeapon, `template weapon hidden: ${without} vs ${withWeapon} opaque pixels`);
  });
  await check('weaponReferenceDroppedOnMultiPartTemplate', async () => {
    const prepared = await runner.prepareReskinRun({ template: template('216火攻兵1'), reference, weaponReference: weaponPicture, userPrompt: '', choice: null, fake: true });
    assert(!prepared.hasWeaponReference && !(await storage.getBlob(storage.blobKey.weaponReference(prepared.runId))), 'weapon picture dropped');
    const deps = recording(weaponDeps());
    await designRun({ ...real205, template: template('216火攻兵1'), weaponReference: weaponPicture }, deps);
    expectRoles(deps, 'reskin-design', ['reskin-target-character']);
  });
  await check('designFailureStaysAtDesign', async () => {
    const failing = weaponDeps(), realStart = failing.start;
    failing.start = async (request) => { if (request.outputKind === 'reskin-design') { failing.calls.start += 1; throw Object.assign(new Error('WORKFLOW_PROVIDER_FAILED'), { outcomeKnown: true }); } return realStart(request); };
    let record = await designRun(real205, failing);
    assert(record.status === 'waiting' && record.checkpoint === 'design' && record.errorCode, `${record.status}/${record.checkpoint}/${record.errorCode}`);
    let refused = '';
    try { await runner.acceptDesign(record.runId); } catch (error) { refused = error.message; }
    assert(refused === 'RESKIN_RUN_NOT_READY', `accepted without a design: ${refused}`);
    record = await runner.redrawDesign(record.runId, '', gptChoice, () => {}, weaponDeps());
    record = await runner.acceptDesign(record.runId);
    assert(record.design === 1 && record.checkpoint === 'pose', `design ${record.design} at ${record.checkpoint}`);
  });
  await check('poseFailureStaysAtPose', async () => {
    let record = await designRun(real205, weaponDeps());
    record = await runner.acceptDesign(record.runId);
    const failing = weaponDeps(), realStart = failing.start;
    failing.start = async (request) => { if (request.outputKind === 'reskin-pose') { failing.calls.start += 1; throw Object.assign(new Error('WORKFLOW_PROVIDER_FAILED'), { outcomeKnown: true }); } return realStart(request); };
    record = await runner.drawPose(record.runId, '', gptChoice, () => {}, failing);
    assert(record.status === 'waiting' && record.checkpoint === 'pose' && record.errorCode, `${record.status}/${record.checkpoint}/${record.errorCode}`);
    let refused = '';
    try { await runner.acceptPose(record.runId); } catch (error) { refused = error.message; }
    assert(refused === 'RESKIN_RUN_NOT_READY', `accepted without a pose image: ${refused}`);
    record = await runner.drawPose(record.runId, '', gptChoice, () => {}, weaponDeps());
    record = await runner.acceptPose(record.runId);
    assert(record.pose === 2 && record.checkpoint === 'sheets', `pose ${record.pose} at ${record.checkpoint}`);
  });
  await check('cancelDuringPoseKeepsTheDesign', async () => {
    let record = await designRun(real205, weaponDeps());
    await runner.acceptDesign(record.runId);
    const deps = fakeDeps((receipt) => (receipt.cancelledByUser ? { status: 'cancelled' } : { status: 'generating' }));
    const running = runner.drawPose(record.runId, '', gptChoice, () => {}, deps);
    await waitFor(() => deps.calls.start === 1);
    await runner.cancelReskinRun(record.runId, deps);
    record = await running;
    assert(record.status === 'waiting' && record.checkpoint === 'pose' && record.design === 0 && !record.errorCode && deps.calls.cancel >= 1, `${record.status}/${record.checkpoint}/${record.errorCode}, cancel ${deps.calls.cancel}`);
    record = await runner.drawPose(record.runId, '', gptChoice, () => {}, weaponDeps());
    record = await runner.acceptPose(record.runId);
    assert(record.checkpoint === 'sheets', record.checkpoint);
    // Cancelling a redraw of the design sheet keeps the earlier sheet too.
    record = await designRun(real205, weaponDeps());
    const again = fakeDeps((receipt) => (receipt.cancelledByUser ? { status: 'cancelled' } : { status: 'generating' }));
    const redrawing = runner.redrawDesign(record.runId, '', gptChoice, () => {}, again);
    await waitFor(() => again.calls.start === 1);
    await runner.cancelReskinRun(record.runId, again);
    record = await redrawing;
    assert(record.status === 'waiting' && record.checkpoint === 'design' && (await runner.loadReskinRunView(record.runId)).designSheet, `${record.status}/${record.checkpoint}`);
  });
  await check('poseResumeSendsNothingNew', async () => {
    await frame.goto('/reskin-smoke');
    const blobOf = (bytes) => new frame.win.Blob([bytes], { type: 'image/png' });
    const complete = async (operationId, projectId) => ({ generationId: operationId, projectId, status: 'complete', providerIssued: true, outputs: [{ outputIndex: 0, acknowledged: false, available: true }], errorCode: null, request: {} });
    const picture = (w, h) => blobOf(pngBytes(w, h, (x) => (x > 200 && x < 400 ? [200, 40, 160, 255] : [33, 217, 33, 255])));
    const runId = await (async () => {
      const r = await frame.import('/src/modules/reskin/runner.ts'); const s = await frame.import('/src/modules/reskin/storage.ts');
      let pose = false;
      const deps = {
        pollMs: 20,
        prepare: async (input) => { pose = input.outputKind === 'reskin-pose'; return { operationId: `op-${crypto.randomUUID()}`, projectId: input.projectId, outputKind: input.outputKind, parameters: input.parameters, finalPrompt: 'p' }; },
        start: async () => ({}), get: (operationId, projectId) => (pose ? new Promise(() => {}) : complete(operationId, projectId)),
        receive: async (receipt, save) => { await save({ request: receipt.request, generationId: receipt.generationId, outputIndex: 0, sha256: '', width: 1536, height: 1024, blob: picture(1536, 1024) }); }, cancel: async () => {},
      };
      const prepared = await r.prepareReskinRun({ template: template('205张让'), reference: blobOf(pngBytes(256, 256, () => [200, 200, 200, 255])), userPrompt: '', choice: gptChoice, fake: false, design: true });
      await r.generateDesign(prepared.runId, gptChoice, () => {}, deps);
      await r.acceptDesign(prepared.runId);
      void r.drawPose(prepared.runId, '', gptChoice, () => {}, deps);
      return until(async () => ((await s.listRuns()).find((run) => run.runId === prepared.runId && run.requests[1]?.status === 'sent'))?.runId, 15_000, 'pose request sent');
    })();
    await frame.reload();
    const r = await frame.import('/src/modules/reskin/runner.ts');
    const calls = { prepare: 0, start: 0 };
    await r.resumePendingRuns({ pollMs: 20, prepare: async () => { calls.prepare += 1; throw new Error('must not prepare'); }, start: async () => { calls.start += 1; }, get: complete,
      receive: async (receipt, save) => { await save({ request: receipt.request, generationId: receipt.generationId, outputIndex: 0, sha256: '', width: 1024, height: 1024, blob: picture(1024, 1024) }); }, cancel: async () => {} });
    const run = await storage.getRun(runId);
    assert(calls.prepare === 0 && calls.start === 0, `sent again: ${JSON.stringify(calls)}`);
    assert(run.requests[1].status === 'received' && run.status === 'waiting' && run.checkpoint === 'pose', `${run.requests[1].status} ${run.status}/${run.checkpoint}`);
  });
  await check('designResumeSendsNothingNew', async () => {
    await frame.goto('/reskin-smoke');
    const blobOf = (bytes) => new frame.win.Blob([bytes], { type: 'image/png' });
    const runId = await (async () => {
      const r = await frame.import('/src/modules/reskin/runner.ts'); const s = await frame.import('/src/modules/reskin/storage.ts');
      const deps = {
        pollMs: 20,
        prepare: async (input) => ({ operationId: `op-${crypto.randomUUID()}`, projectId: input.projectId, outputKind: input.outputKind, parameters: input.parameters, finalPrompt: 'p' }),
        start: async () => ({}), get: () => new Promise(() => {}), receive: async () => {}, cancel: async () => {},
      };
      const prepared = await r.prepareReskinRun({ template: template('205张让'), reference: blobOf(pngBytes(256, 256, () => [200, 200, 200, 255])), userPrompt: '', choice: gptChoice, fake: false, design: true });
      void r.generateDesign(prepared.runId, gptChoice, () => {}, deps);
      return until(async () => ((await s.listRuns()).find((run) => run.runId === prepared.runId && run.requests[0]?.status === 'sent'))?.runId, 15_000, 'design request sent');
    })();
    await frame.reload();
    const r = await frame.import('/src/modules/reskin/runner.ts');
    const calls = { prepare: 0, start: 0 };
    const designPng = pngBytes(1536, 1024, (x) => (x > 200 && x < 400 ? [200, 40, 160, 255] : [33, 217, 33, 255]));
    const deps = { pollMs: 20, prepare: async () => { calls.prepare += 1; throw new Error('must not prepare'); }, start: async () => { calls.start += 1; },
      get: async (operationId, projectId) => ({ generationId: operationId, projectId, status: 'complete', providerIssued: true, outputs: [{ outputIndex: 0, acknowledged: false, available: true }], errorCode: null, request: {} }),
      receive: async (receipt, save) => { await save({ request: receipt.request, generationId: receipt.generationId, outputIndex: 0, sha256: '', width: 1536, height: 1024, blob: blobOf(designPng) }); },
      cancel: async () => {} };
    await r.resumePendingRuns(deps);
    const run = await storage.getRun(runId);
    assert(calls.prepare === 0 && calls.start === 0, `sent again: ${JSON.stringify(calls)}`);
    assert(run.requests[0].status === 'received' && run.status === 'waiting' && run.checkpoint === 'design', `${run.requests[0].status} ${run.status}/${run.checkpoint}`);
  });
  await check('cancelDuringDesignCancelsRun', async () => {
    const deps = fakeDeps((receipt) => (receipt.cancelledByUser ? { status: 'cancelled' } : { status: 'generating' }));
    const prepared = await runner.prepareReskinRun({ ...real205, design: true });
    const running = runner.generateDesign(prepared.runId, gptChoice, () => {}, deps);
    await waitFor(() => deps.calls.start === 1);
    await runner.cancelReskinRun(prepared.runId, deps);
    const record = await running;
    assert(record.status === 'cancelled', record.status);
    assert(deps.calls.cancel >= 1, `cancel ${deps.calls.cancel}`);
  });
  await check('unreadableWeaponReferenceIsRefused', async () => {
    let refused = '';
    try { await runner.prepareReskinRun({ template: template('506魔神张角'), reference, weaponReference: new Blob(['x'], { type: 'image/png' }), userPrompt: '', choice: null, fake: true }); } catch (error) { refused = error.message; }
    assert(refused === 'RESKIN_WEAPON_REFERENCE_UNREADABLE', `refused with ${refused}`);
  });
  // ---- final review fixes ----
  const runIds = async () => new Set((await storage.listRuns()).map((run) => run.runId));
  const enabled = (name) => until(() => frame.buttons(name).find((button) => !button.disabled), 30_000, `${name} enabled`);
  /** 设定图 and 同姿势图 through the page (the checkbox is ticked), up to ①. */
  const passDesignAndPose = async () => {
    (await enabled('生成三视图')).click();
    await frame.wait('[data-reskin-step="design"] img[alt="三视图"]', 60_000);
    (await enabled('满意，下一步')).click();
    await frame.wait('[data-reskin-step="pose"] img[alt="模板姿势"]', 60_000);
    (await enabled('生成同姿势图')).click();
    await frame.wait('[data-reskin-step="pose"] img[alt="同姿势图"]', 60_000);
    (await enabled('满意，下一步')).click();
    await frame.wait('[data-reskin-step="sheets"]', 30_000);
  };
  const startComposer = async (templateId) => {
    await frame.goto('/?reskinFake=1');
    await frame.wait('[data-reskin-template-card]');
    frame.$(`[data-reskin-template-card][data-template-id="${templateId}"]`).click();
    frame.setFile('[data-reskin-reference-input]', referencePng);
  };
  const hueOf = (hex) => { const [r, g, b] = hexRgb(hex).map((v) => v / 255); const max = Math.max(r, g, b), min = Math.min(r, g, b); if (max === min) return null; const h = max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min); return (h * 60 + 360) % 360; };
  const farFromGreen = (hex) => { const h = hueOf(hex); return h === null || Math.min(Math.abs(h - 128), 360 - Math.abs(h - 128)) >= 40; };
  await check('backgroundsAvoidWeaponPictureAndDesignColours', async () => {
    const grey = pngBlob(256, 512, () => [128, 128, 128, 255]), green = pngBlob(120, 360, () => [40, 200, 60, 255]);
    const plain = await runner.prepareReskinRun({ template: template('506魔神张角'), reference: grey, weaponReference: green, userPrompt: '', choice: null, fake: true });
    const canvas = plain.requests.find((r) => r.kind === 'weapon').plan.backgroundColor;
    assert(farFromGreen(canvas), `weapon canvas ${canvas} is close to the green weapon picture`);
    // A design sheet painted in new colours: the parts sheets and the weapon canvas avoid them too.
    const greenDesign = weaponDeps();
    greenDesign.receive = async (receipt, save) => {
      greenDesign.calls.receive += 1;
      const [w, h] = receipt.request.parameters.size.split('x').map(Number), rgb = hexRgb(receipt.request.parameters.backgroundColor), paint = receipt.request.outputKind === 'reskin-design';
      await save({ request: receipt.request, generationId: receipt.generationId, outputIndex: 0, sha256: '', width: w, height: h, blob: pngBlob(w, h, (x) => (paint && x > 100 && x < 1300 ? [40, 200, 60, 255] : [...rgb, 255])) });
    };
    let record = await designRun({ ...real506, reference: grey }, greenDesign);
    record = await approveDesignAndPose(record.runId, gptChoice, greenDesign);
    for (const request of record.requests.filter((r) => r.kind === 'sheet' || r.kind === 'weapon')) assert(farFromGreen(request.plan.backgroundColor), `${request.kind} background ${request.plan.backgroundColor} is close to the design sheet's green`);
  });
  await check('redrawWithoutModelSendsOnce', async () => {
    let record = await designRun(real205, weaponDeps());
    let refused = '';
    try { await runner.redrawDesign(record.runId, '', null, () => {}); } catch (error) { refused = error.message; }
    assert(refused === 'RESKIN_MODEL_UNSUPPORTED', `refused with ${refused}`);
    record = await storage.getRun(record.runId);
    assert(!record.requests.some((r) => r.kind === 'design' && r.status === 'pending'), 'no design request left waiting to be sent');
    // An older unsent design request (an interrupted page can leave one) is never sent along with the new one.
    record.requests.push({ ...record.requests[0], status: 'pending', operationId: null, finalPrompt: null, errorCode: null, note: 'stale' });
    await storage.saveRun(record);
    const deps = recording(weaponDeps());
    record = await runner.redrawDesign(record.runId, '', gptChoice, () => {}, deps);
    assert(rolesOf(deps, 'reskin-design').length === 1, `design requests sent: ${rolesOf(deps, 'reskin-design').length}`);
    assert(record.requests.find((r) => r.note === 'stale').status === 'failed', 'the stale request is marked failed');
  });
  await check('pageShowsFailedRedraw', async () => {
    let record = await designRun(real205, weaponDeps());
    const failing = weaponDeps(), realStart = failing.start;
    failing.start = async (request) => { if (request.outputKind === 'reskin-design') { failing.calls.start += 1; throw Object.assign(new Error('WORKFLOW_PROVIDER_FAILED'), { outcomeKnown: true }); } return realStart(request); };
    record = await runner.redrawDesign(record.runId, '袖子更宽', gptChoice, () => {}, failing);
    assert(record.checkpoint === 'design' && record.errorCode, `${record.checkpoint}/${record.errorCode}`);
    await frame.goto('/?reskinFake=1');
    await frame.wait('[data-reskin-recent] button');
    frame.$('[data-reskin-recent] button').click();
    await frame.wait('[data-reskin-step="design"] img[alt="三视图"]', 30_000);
    await frame.waitText('这次没画成');
  });
  await check('pageRetryNeverSendsDesign', async () => {
    await startComposer('205张让');
    (await until(() => frame.$('[data-reskin-design-toggle]'), 5000, 'design checkbox')).click();
    await passDesignAndPose();
    const run = (await storage.listRuns()).find((entry) => entry.checkpoint === 'sheets' && entry.requests.some((r) => r.kind === 'design'));
    // Break the first parts sheet so 开始生成 fails with a retry-able problem.
    await storage.deleteBlob(storage.blobKey.sheet(run.runId, run.requests.findIndex((r) => r.kind === 'sheet')));
    (await frame.waitButton('开始生成')).click();
    const retry = await until(() => frame.buttons('重试').find((button) => !button.disabled), 30_000, '重试 shown');
    const before = await runIds();
    retry.click();
    await frame.wait('[data-reskin-step="sheets"]', 30_000);
    const fresh = (await storage.listRuns()).find((entry) => !before.has(entry.runId));
    assert(fresh && !fresh.requests.some((r) => r.kind === 'design'), `retry made ${fresh ? fresh.requests.map((r) => r.kind) : 'no run'}`);
  });
  await check('runsWithoutWeaponStillOpen', async () => {
    assert(plainRunId, 'needs multiPartTemplateSkipsWeapon');
    const view = await runner.loadReskinRunView(plainRunId);
    assert(await onlyHeadDiffers(view.runtime.skeleton, '216火攻兵1', SKEL_216), 'run without weapon plays');
    const runId = 'e'.repeat(32), t = template('205张让');
    const page = new Blob([await templateFile('205张让', 'export/enemy_0205.png')], { type: 'image/png' });
    for (const [key, blob] of [[storage.blobKey.reference(runId), reference], [storage.blobKey.page(runId), page], [storage.blobKey.sheet(runId, 0), pngBlob(8, 8, () => [1, 2, 3, 255])], [storage.blobKey.result(runId, 0), pngBlob(8, 8, () => [1, 2, 3, 255])], [storage.blobKey.manifest(runId), new Blob(['{"templateId":"205张让"}'])]]) await storage.putBlob(key, blob);
    await storage.saveRun({ runId, createdAt: new Date().toISOString(), templateId: '205张让', templateVersion: t.version, userPrompt: '', status: 'done', operationIds: ['op-legacy'], finalPrompts: ['p'], sheetCount: 1, receivedSheets: 1, warnings: [], suspectRegions: [], errorCode: null, fake: false, remoteModelId: 'gpt-image-2' });
    const legacy = await runner.loadReskinRunView(runId);
    assert(legacy.legacy && legacy.runtime && !legacy.runtime.skeleton, 'legacy run plays the template skeleton');
    await plays('205张让', legacy.runtime);
    assert(same((await zipOf(runId))['enemy_0205.skel.bytes'], await templateFile('205张让', 'export/enemy_0205.skel.bytes')), 'legacy download keeps the template skeleton');
  });

  // ---- the page, driven inside an iframe ----
  const playersReady = (count) => until(() => frame.$$('[data-reskin-result] [data-template-player="ready"]').length === count, 60_000, `${count} players ready`);
  const setDesignChecked = async (wanted) => { const box = await until(() => frame.$('[data-reskin-design-toggle]'), 5000, 'design checkbox'); if (box.checked !== wanted) box.click(); };
  const setPartModeUi = async (label) => { const btn = await until(() => [...frame.$$('[data-reskin-part-mode] button')].find((b) => b.textContent.includes(label)), 5000, label); if (btn.getAttribute('aria-pressed') !== 'true') btn.click(); };
  await check('pageFakeRun', async () => {
    const startedAt = new Date().toISOString();
    await frame.goto('/?reskinFake=1');
    await frame.wait('[data-reskin-template-card]');
    await setDesignChecked(false);
    await setPartModeUi('沿用模板轮廓');
    const cards = frame.$$('[data-reskin-template-card]').length;
    assert(cards === 17, `cards ${cards}`);
    const start = () => frame.buttons('开始换皮')[0];
    assert(start()?.disabled === true, 'disabled before a picture is chosen');
    frame.$('[data-reskin-template-card][data-template-id="205张让"]').click();
    frame.setFile('[data-reskin-reference-input]', referencePng);
    await frame.waitText('发送 1 次生图请求');
    await until(() => start() && !start().disabled, 5000, 'start enabled');
    start().click();
    // React commits the click's state update just after the event; then the button must be disabled (or gone).
    await until(() => !start() || start().disabled, 2000, 'disabled right after clicking');
    start()?.click();
    // ① parts sheet: nothing is sent until the user confirms.
    await frame.wait('[data-reskin-step="sheets"]');
    await frame.waitText('将重画 24 个部件，武器、特效和坐骑保持原样', 5000);
    (await frame.waitButton('开始生成')).click();
    // ② generated: redraw only the weapon (without weapon reference, it recolors in template outline), then undo.
    await frame.wait('[data-reskin-step="generated"]', 180_000);
    frame.within('[data-reskin-repaint] .rs-chips button', '武器').click();
    await until(() => frame.$('[data-reskin-part="fuchen1"]')?.getAttribute('aria-pressed') === 'true', 5000, 'weapon quick select picks fuchen1');
    await frame.waitText('未上传武器参考图，武器将沿用模板轮廓重绘颜色、材质和花纹', 5000);
    await frame.waitText('发送 1 次生图请求', 5000);
    frame.setValue(frame.byLabel('修改要求'), '拂尘改成金色');
    (await frame.waitButton('重画选中的部件')).click();
    await frame.wait('.rs-undo', 60_000);
    const fresh = frame.$$('[data-reskin-part]').filter((cell) => cell.querySelector('.rs-badge-new')).map((cell) => cell.dataset.reskinPart);
    assert(JSON.stringify(fresh) === JSON.stringify(['fuchen1']), `only the weapon is new: ${fresh}`);
    frame.within('.rs-undo button', '撤销').click();
    await frame.gone('.rs-undo', 20_000);
    (await frame.waitButton('满意，下一步')).click();
    // ③ preview, then ④ done.
    await frame.wait('[data-reskin-result][data-reskin-step="preview"]', 30_000);
    await playersReady(2);
    (await frame.waitButton('满意，完成')).click();
    await frame.wait('[data-reskin-result][data-reskin-step="done"]', 30_000);
    await playersReady(2);
    assert(frame.$$('[data-reskin-result] canvas').length === 2, 'two players');
    assert(frame.buttons('下载 Spine 文件').length === 1, 'download button');
    // The result sits below the form: the page column must scroll (it once had overflow:hidden).
    const column = frame.$('.rs-page');
    assert(frame.win.getComputedStyle(column).overflowY === 'auto' && column.scrollHeight > column.clientHeight, 'page column scrolls');
    column.scrollTop = column.scrollHeight;
    await sleep(100);
    assert(frame.$('[data-reskin-result]').getBoundingClientRect().bottom <= frame.win.innerHeight + 1, 'result bottom reachable');
    column.scrollTop = 0;
    frame.setValue(frame.byLabel('换皮预览动作'), 'skill3');
    await until(() => frame.$$('[data-reskin-result] select[aria-label="模板动作"]').every((select) => select.value === 'skill3'), 10_000, 'players follow skill3');
    const runs = (await listRuns()).filter((run) => run.createdAt >= startedAt && run.templateId === '205张让').length;
    assert(runs === 1, `runs started by the page: ${runs}`);
    assert(!/region|atlas|mesh/iu.test(frame.doc.body.innerText), 'no technical words on the page');
  });
  await check('retryRerunsTheRunOnScreen', async () => {
    // Still on the 205 result from pageFakeRun. Selecting another card must not change what 再来一次 sends.
    const startedAt = new Date().toISOString();
    frame.$('[data-reskin-template-card][data-template-id="217双刀兵"]').click();
    (await frame.waitButton(/^再来一次/u)).click();
    // 再来一次 stops at ① like a new run: it sends nothing by itself.
    await frame.wait('[data-reskin-step="sheets"]');
    await until(async () => (await listRuns()).some((run) => run.createdAt >= startedAt && run.status === 'waiting' && run.checkpoint === 'sheets'), 60_000, 'retry waiting at ①');
    const templates = (await listRuns()).filter((run) => run.createdAt >= startedAt).map((run) => run.templateId);
    assert(JSON.stringify(templates) === JSON.stringify(['205张让']), `retried ${templates}`);
  });
  await check('newRunClearsTheScreen', async () => {
    await frame.wait('[data-reskin-step]');
    (await frame.waitButton('新建换皮')).click();
    await frame.gone('[data-reskin-step]', 5000);
    await frame.wait('[data-reskin-drop]', 5000);
    await frame.reload(); await frame.wait('[data-reskin-template-card]');
    const pressed = frame.$('[data-reskin-template-card][aria-pressed="true"]')?.getAttribute('data-template-id');
    assert(pressed === '217双刀兵', `last chosen template is preselected (${pressed})`);
  });
  await check('resumeAfterReloadSendsNothing', async () => {
    await frame.goto('/reskin-smoke');
    const runId = await (async () => {
      const r = await frame.import('/src/modules/reskin/runner.ts'); const s = await frame.import('/src/modules/reskin/storage.ts');
      const choice = { id: 'm1', remoteModelId: 'gpt-image-2', modelName: 'gpt-image-2', credentialConfigured: true, capabilities: { maxReferenceCount: 4, supportedSizes: ['1536x1024', '1024x1536'], supportsAlpha: true, maxBatchCount: 1 } };
      const deps = { pollMs: 20, prepare: async (input) => ({ operationId: `op-${crypto.randomUUID()}`, projectId: input.projectId, finalPrompt: 'p' }), start: async () => ({}), get: () => new Promise(() => {}), receive: async () => {}, cancel: async () => {} };
      const prepared = await r.prepareReskinRun({ template: template('205张让'), reference: new frame.win.Blob([pngBytes(256, 256, () => [200, 200, 200, 200])], { type: 'image/png' }), userPrompt: '', choice, fake: false });
      void r.generateReskinRun(prepared.runId, choice, () => {}, deps);
      return until(async () => ((await s.listRuns()).find((run) => run.runId === prepared.runId && run.status === 'generating' && run.requests[0]?.status === 'sent'))?.runId, 10_000, 'run reached generating');
    })();
    await frame.reload(); // the tab is closed and reopened: the in-flight polling is gone
    const r = await frame.import('/src/modules/reskin/runner.ts');
    let starts = 0;
    const black = new frame.win.Blob([pngBytes(1536, 1024, () => [0, 0, 0, 255])], { type: 'image/png' });
    const deps = { pollMs: 20, prepare: async () => { throw new Error('must not prepare'); }, start: async () => { starts += 1; },
      get: async (operationId, projectId) => ({ generationId: operationId, projectId, status: 'complete', providerIssued: true, outputs: [{ outputIndex: 0, acknowledged: false, available: true }], errorCode: null, request: {} }),
      receive: async (receipt, save) => { await save({ request: receipt.request, generationId: receipt.generationId, outputIndex: 0, sha256: '', width: 1536, height: 1024, blob: black }); }, cancel: async () => {} };
    await r.resumePendingRuns(deps);
    const run = await storage.getRun(runId);
    assert(run.status === 'waiting' && run.checkpoint === 'generated', `resumed run waits at ② (${run.status}/${run.checkpoint})`);
    assert(starts === 0, `starts ${starts}`);
  });
  await check('historyVisibleWhileResuming', async () => {
    const version = template('205张让').version;
    const runId = 'f'.repeat(32);
    await storage.putBlob(storage.blobKey.reference(runId), pngBlob(64, 64, () => [180, 180, 180, 180]));
    await storage.saveRun({ runId, createdAt: new Date().toISOString(), templateId: '205张让', templateVersion: version, userPrompt: '', status: 'generating', operationIds: ['slow-op-1'], finalPrompts: [], sheetCount: 1, receivedSheets: 0, warnings: [], suspectRegions: [], errorCode: null, fake: false, remoteModelId: 'gpt-image-2' });
    await frame.goto('/reskin');
    await until(() => frame.within('[data-reskin-recent] li', '生成中'), 4000, 'recent shows 生成中');
  });
  await check('pageNeedsModelWithoutFakeMode', async () => {
    await frame.goto('/reskin');
    await frame.wait('[data-reskin-template-card]');
    frame.$('[data-reskin-template-card][data-template-id="205张让"]').click();
    frame.setFile('[data-reskin-reference-input]', referencePng);
    // No model configured: the send button offers setup and opens the settings drawer in place.
    const setup = await frame.waitButton('先配置接口');
    assert(frame.buttons('开始换皮').length === 0, 'no model, no start');
    setup.click();
    await frame.wait('[data-settings-drawer]', 30_000);
    assert(frame.win.location.pathname === '/', 'stays on the reskin page');
    (await frame.waitButton('关闭接口设置')).click();
    await frame.gone('[data-settings-drawer]', 5000);
  });
  await check('routesShowOnlyReskin', async () => {
    await frame.goto('/reskin');
    await frame.wait('[data-reskin-template-card]');
    assert(frame.win.location.pathname === '/', '/reskin moves to /');
    await frame.goto('/history-projects');
    await frame.wait('[data-reskin-template-card]');
    assert(frame.$$('a[href="/workflow"], a[href^="/history-projects"]').length === 0, 'no way into hidden pages');
    await frame.goto('/workflow');
    await frame.wait('.wf-app');
    assert(frame.$$('[data-reskin-template-card]').length === 0, 'six-step still opens at /workflow');
  });
  await check('pasteAndDropSetThePicture', async () => {
    await frame.goto('/?reskinFake=1');
    await frame.wait('[data-reskin-template-card]');
    const send = (type) => {
      const data = new frame.win.DataTransfer(); data.items.add(new frame.win.File([referencePng], 'lx.png', { type: 'image/png' }));
      if (type === 'paste') frame.win.dispatchEvent(new frame.win.ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
      else frame.$('[data-reskin-drop]').dispatchEvent(new frame.win.DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    };
    send('paste');
    await frame.wait('[data-reskin-reference-preview]', 5000);
    (await frame.waitButton('移除角色图')).click();
    await frame.gone('[data-reskin-reference-preview]', 5000);
    send('drop');
    await frame.wait('[data-reskin-reference-preview]', 5000);
  });
  await check('themeToggleIsRemembered', async () => {
    await frame.goto('/?reskinFake=1');
    await frame.wait('[data-theme-toggle]');
    const theme = () => frame.doc.documentElement.dataset.theme;
    assert(theme() === 'light', `light by default (${theme()})`);
    frame.$('[data-theme-toggle]').click();
    await until(() => theme() === 'dark', 2000, 'dark');
    await frame.reload(); await frame.wait('[data-theme-toggle]');
    assert(theme() === 'dark', 'remembered after reload');
    frame.$('[data-theme-toggle]').click();
    await until(() => theme() === 'light', 2000, 'light again');
  });

  await check('pageDesignFlow', async () => {
    await startComposer('205张让');
    await setPartModeUi('沿用模板轮廓');
    await frame.waitText('先生成三视图和同姿势图（推荐，多 2 次请求）');
    await setDesignChecked(true);
    await frame.waitText('将发送 1 次生图请求，约 1 分钟');
    (await enabled('生成三视图')).click();
    await frame.wait('[data-reskin-step="design"] img[alt="三视图"]', 60_000);
    assert(['三视图', '同姿势图'].every((label) => frame.$('[data-reskin-steps]')?.textContent.includes(label)), 'the step bar shows 设定图 and 同姿势图');
    (await enabled('满意，下一步')).click();
    // The template's pose is there to compare with; nothing is sent until 生成同姿势图 is clicked.
    await frame.wait('[data-reskin-step="pose"] img[alt="模板姿势"]', 60_000);
    assert(!frame.$('[data-reskin-step="pose"] img[alt="同姿势图"]'), 'no pose image yet');
    await frame.waitText('将发送 1 次生图请求，约 1 分钟');
    assert(frame.buttons('满意，下一步')[0].disabled, 'cannot go on without a pose image');
    (await enabled('生成同姿势图')).click();
    await frame.wait('[data-reskin-step="pose"] img[alt="同姿势图"]', 60_000);
    (await enabled('满意，下一步')).click();
    await frame.wait('[data-reskin-step="sheets"]', 30_000);
    await frame.waitText('将发送 1 次生图请求，约 1 分钟');
  });
  await check('pagePoseBackAndForth', async () => {
    await startComposer('205张让');
    (await until(() => frame.$('[data-reskin-design-toggle]'), 5000, 'design checkbox')).click();
    const before = await runIds();
    await passDesignAndPose();
    // ① 返回同姿势图 and 返回设定图 lose nothing that was paid for.
    (await enabled('返回同姿势图')).click();
    await frame.wait('[data-reskin-step="pose"] img[alt="同姿势图"]', 30_000);
    frame.setValue(await until(() => { const box = frame.byLabel('同姿势图修改要求'); return box && !box.disabled ? box : null; }, 30_000, 'note box'), '再瘦一点');
    (await enabled('再画一次')).click();
    await until(async () => (await storage.listRuns()).some((run) => !before.has(run.runId) && run.requests.filter((r) => r.kind === 'pose' && r.status === 'received').length === 2), 60_000, 'second pose image');
    (await enabled('返回三视图')).click();
    await frame.wait('[data-reskin-step="design"] img[alt="三视图"]', 30_000);
    const run = (await storage.listRuns()).find((entry) => !before.has(entry.runId));
    assert(run.requests.filter((r) => r.kind === 'design').length === 1 && run.requests.filter((r) => r.kind === 'pose').length === 2 && run.requests[2].note === '再瘦一点', run.requests.map((r) => r.kind).join(','));
  });
  await check('pagePartReference', async () => {
    await startComposer('205张让');
    (await enabled('开始换皮')).click();
    (await enabled('开始生成')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    (await until(() => { const tile = frame.$('[data-reskin-part="tou"]'); return tile && !tile.disabled ? tile : null; }, 30_000, 'head tile')).click();
    // A file that is not a picture: said, nothing sent, the selection stays.
    frame.setFile('[data-reskin-part-reference-input]', new Uint8Array([1, 2, 3]), 'broken.png');
    await frame.wait('[data-reskin-part-reference-preview]');
    (await enabled('重画选中的部件')).click();
    await frame.waitText('参考图读不出来，换一张 PNG 或 JPG。');
    assert(frame.$('[data-reskin-part="tou"]').getAttribute('aria-pressed') === 'true', 'the head is still chosen');
    // A good one is used for this redraw only.
    frame.setFile('[data-reskin-part-reference-input]', weaponPng, 'face.png');
    (await enabled('重画选中的部件')).click();
    await frame.wait('.rs-undo', 60_000);
    await until(() => !frame.$('[data-reskin-part-reference-preview]'), 10_000, 'the picture is cleared after the redraw');
  });
  await check('pageDesignRedrawAndBack', async () => {
    await startComposer('205张让');
    frame.setFile('[data-reskin-weapon-input]', weaponPng, 'brush.png');
    await frame.wait('[data-reskin-weapon-preview]');
    (await until(() => frame.$('[data-reskin-design-toggle]'), 5000, 'design checkbox')).click();
    const before = await runIds();
    (await frame.waitButton('生成三视图')).click();
    await frame.wait('[data-reskin-step="design"] img[alt="三视图"]', 60_000);
    frame.setValue(frame.byLabel('三视图修改要求'), '袖子更宽');
    (await frame.waitButton('再画一次')).click();
    await until(async () => (await storage.listRuns()).some((run) => !before.has(run.runId) && run.requests.filter((r) => r.kind === 'design' && r.status === 'received').length === 2), 60_000, 'second design received');
    await frame.wait('[data-reskin-step="design"] img[alt="三视图"]', 30_000);
    // The redraw finishes on the page a moment after storage has it: wait until the button is usable again.
    (await until(() => frame.buttons('返回修改').find((button) => !button.disabled), 30_000, '返回修改 enabled')).click();
    await until(() => !frame.$('[data-reskin-step="design"]'), 5000, 'back at the composer');
    assert(frame.$('[data-reskin-reference-preview]') && frame.$('[data-reskin-weapon-preview]'), 'both pictures kept');
    assert(frame.$('[data-reskin-design-toggle]').checked, 'the design checkbox stays ticked');
  });
  await check('pageWeaponUpload', async () => {
    await startComposer('506魔神张角');
    await setDesignChecked(false);
    await setPartModeUi('沿用模板轮廓');
    const input = await until(() => frame.$('[data-reskin-weapon-input]'), 5000, 'weapon input');
    assert(!input.disabled, 'weapon input enabled on 506');
    await frame.waitText('不传用模板武器', 5000);
    frame.setFile('[data-reskin-weapon-input]', weaponPng, 'brush.png');
    await frame.wait('[data-reskin-weapon-preview]');
    frame.$('[data-reskin-template-card][data-template-id="216火攻兵1"]').click();
    await until(() => frame.$('[data-reskin-weapon-input]')?.disabled, 5000, 'weapon input disabled on 216');
    await frame.waitText('这个模板的武器不能换形');
    const before = await runIds();
    (await frame.waitButton('开始换皮')).click();
    await frame.wait('[data-reskin-step="sheets"]', 30_000);
    const run = (await storage.listRuns()).find((entry) => !before.has(entry.runId));
    assert(run && !run.hasWeaponReference, 'no weapon picture kept on 216');
  });
  await check('pageWeaponImageErrors', async () => {
    await startComposer('506魔神张角');
    await setDesignChecked(false);
    frame.setFile('[data-reskin-weapon-input]', new Uint8Array(21 * 1024 * 1024), 'huge.png');
    (await frame.waitButton('开始换皮')).click();
    await frame.waitText('武器图超过 20 MB，换一张小一点的图。', 15_000);
  });

  await check('pageWeaponSliders', async () => {
    await startComposer('506魔神张角');
    await setDesignChecked(false);
    await setPartModeUi('沿用模板轮廓');
    frame.setFile('[data-reskin-weapon-input]', weaponPng, 'brush.png');
    await frame.wait('[data-reskin-weapon-preview]');
    (await frame.waitButton('开始换皮')).click();
    (await until(() => frame.buttons('开始生成').find((button) => !button.disabled), 30_000, '开始生成 enabled')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    // The page finishes the generation a moment after the step appears: wait until the slider is usable.
    const usable = (name) => until(() => { const element = frame.$(`[data-reskin-slider="${name}"]`); return element && !element.disabled ? element : null; }, 10_000, `${name} enabled`);
    const slider = await usable('武器大小');
    await frame.waitText('武器大小：100%'); await frame.waitText('武器旋转：不转');
    frame.setValue(slider, '150');
    try { await frame.waitText('武器大小：150%', 3000); }
    catch { const now = frame.$('[data-reskin-slider="武器大小"]'); throw new Error(`slider did not take 150: connected=${slider.isConnected} same=${now === slider} value=${now?.value} disabled=${now?.disabled}`); }
    await until(async () => (await storage.listRuns()).some((run) => run.weaponLength === 150), 10_000, 'size saved');
    frame.setValue(await usable('武器旋转'), '-30');
    await frame.waitText('武器旋转：逆时针 30°');
    await until(async () => (await storage.listRuns()).some((run) => run.weaponLength === 150 && run.weaponTurn === -30), 10_000, 'turn saved');
    // Back to the sheet version of the weapon: no new-shape weapon, so no slider. (Saving the length rebuilds the page first.)
    (await until(() => { const tile = frame.$('[data-reskin-part="00z_4"]'); return tile && !tile.disabled ? tile : null; }, 30_000, 'weapon tile enabled')).click();
    (await until(() => frame.buttons('第 1 版').find((button) => !button.disabled), 10_000, '第 1 版')).click();
    await until(() => !frame.$('[data-reskin-slider="武器大小"]') && !frame.$('[data-reskin-slider="武器旋转"]'), 10_000, 'sliders hidden');
  });
  await check('pageWeaponTurnsWhileDragged', async () => {
    await startComposer('506魔神张角');
    frame.setFile('[data-reskin-weapon-input]', weaponPng, 'brush.png');
    await frame.wait('[data-reskin-weapon-preview]');
    (await frame.waitButton('开始换皮')).click();
    (await until(() => frame.buttons('开始生成').find((button) => !button.disabled), 30_000, '开始生成 enabled')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    (await until(() => frame.buttons('满意，下一步').find((button) => !button.disabled), 30_000, 'next step')).click();
    await frame.wait('[data-reskin-step="preview"]', 30_000);
    const players = await until(() => { const ready = frame.$$('[data-template-player="ready"]'); return ready.length === 2 ? ready : null; }, 30_000, 'both players');
    const canvasOf = (index) => frame.$$('[data-template-player] canvas')[index], picture = (index) => canvasOf(index).toDataURL(), canvas = canvasOf(1);
    const usable = (name) => until(() => { const element = frame.$(`[data-reskin-slider="${name}"]`); return element && !element.disabled ? element : null; }, 10_000, `${name} enabled`);
    const slider = await usable('武器旋转'), runId = await until(async () => (await storage.listRuns()).find((run) => run.checkpoint === 'preview')?.runId, 10_000, 'run'), still = picture(1), template205 = picture(0);
    assert(players.length === 2 && still !== template205, 'the new skin next to the template');
    const sliderRect = slider.getBoundingClientRect(), canvasRect = canvas.getBoundingClientRect(), parts = frame.$('[data-reskin-part]').getBoundingClientRect().top;
    const beside = sliderRect.left >= canvasRect.right - 8 && sliderRect.top < canvasRect.bottom;
    const below = sliderRect.top - canvasRect.bottom;
    assert((beside || (below > 0 && below < 260)) && sliderRect.bottom < parts, `the sliders sit next to the preview (beside=${beside}, below=${below.toFixed(0)} px), above the parts`);
    // Held: the weapon turns at once, and nothing is saved however long one looks at it.
    const pointer = (target, type) => target.dispatchEvent(new frame.win.PointerEvent(type, { bubbles: true, pointerId: 1 }));
    pointer(slider, 'pointerdown');
    const turned = new Set();
    for (const turn of ['20', '60', '100']) { frame.setValue(slider, turn); await until(() => picture(1) !== still && !turned.has(picture(1)), 3000, `the preview at ${turn}°`); turned.add(picture(1)); }
    await sleep(700);
    assert(!(await storage.getRun(runId)).weaponTurn && !slider.disabled, 'not saved while held');
    assert(picture(0) === template205, 'the template stays as it is');
    const dragged = picture(1);
    pointer(frame.win, 'pointerup');
    await until(async () => (await storage.getRun(runId)).weaponTurn === 100, 5000, 'saved once let go');
    await usable('武器旋转'); await sleep(200);
    assert(canvasOf(1) === canvas && picture(1) === dragged, 'shown on without loading the character again');
    // What was shown while dragging is what the saved files show.
    await frame.reload();
    (await until(() => frame.$$('[data-reskin-recent] button').find((button) => !button.disabled), 30_000, 'recent run')).click();
    await frame.wait('[data-reskin-step="preview"]', 30_000);
    await until(() => frame.$$('[data-template-player="ready"]').length === 2, 30_000, 'both players again');
    await frame.waitText('武器旋转：顺时针 100°');
    frame.$$('[data-template-player] button').filter((button) => button.textContent === '适合窗口').at(-1).click();
    const saved = await storage.getBlob(storage.blobKey.skeleton(runId)); assert(saved, 'skeleton saved');
    const places = (await runner.weaponPlacesOf(runId))(100, 100), { readSkel: read, refString: nameOf } = await import('/src/modules/reskin/skel/codec.ts'), doc = read(new Uint8Array(await saved.arrayBuffer()));
    for (const place of places) assert(sameRegion(doc.skins[place.skin].slots.find((group) => group.slot === place.slot).entries.find((entry) => nameOf(doc, entry.key) === place.attachment).attachment, place), 'the saved skeleton has what was shown');
    // Another size is loaded again (it may be cut finer), with the turn kept.
    const turnedCanvas = canvasOf(1);
    frame.setValue(await usable('武器大小'), '180');
    await until(async () => (await storage.getRun(runId)).weaponLength === 180, 5000, 'size saved');
    assert((await storage.getRun(runId)).weaponTurn === 100, 'the turn is kept');
    // For a moment the new canvas still carries the "ready" of the one before.
    await until(() => canvasOf(1) !== turnedCanvas, 30_000, 'loading again'); await sleep(300);
    await until(() => frame.$$('[data-template-player="ready"]').length === 2, 30_000, 'loaded again'); await usable('武器大小'); await sleep(300);
    // A long weapon turned out of the picture: the character gets a little smaller, unless one chose the size oneself.
    const onEdge = () => { const shown = canvasOf(1), copy = new frame.win.OffscreenCanvas(shown.width, shown.height), pen = copy.getContext('2d'); pen.drawImage(shown, 0, 0); const { data } = pen.getImageData(0, 0, shown.width, shown.height); let count = 0; for (let y = 0; y < shown.height; y += 1) for (const x of [0, shown.width - 1]) if (data[(y * shown.width + x) * 4 + 3] > 60) count += 1; for (let x = 0; x < shown.width; x += 1) for (const y of [0, shown.height - 1]) if (data[(y * shown.width + x) * 4 + 3] > 60) count += 1; return count; };
    const zoomText = () => frame.$$('.tl-player-zoom output').at(-1).textContent, before = zoomText(), seen = new Set(), slide = await usable('武器旋转');
    pointer(slide, 'pointerdown');
    for (let turn = -180; turn <= 180; turn += 30) { frame.setValue(slide, String(turn)); await sleep(120); assert(onEdge() === 0, `the weapon leaves the picture at ${turn}°`); seen.add(zoomText()); }
    assert(seen.size > 1 && [...seen].every((zoom) => parseInt(zoom, 10) <= parseInt(before, 10)), `zoom ${before} → ${[...seen]}`);
    frame.$$('[aria-label="放大角色"]').at(-1).click(); await sleep(100);
    const chosen = zoomText();
    for (const turn of ['90', '0', '-90', '100']) { frame.setValue(slide, turn); await sleep(120); assert(zoomText() === chosen, 'a size one chose stays'); }
    pointer(frame.win, 'pointerup'); await sleep(500); await usable('武器旋转');
  });
  await check('reeditAfterDoneThroughRunner', async () => {
    // Full runner-level verification of returning from `done` to every earlier step (1..5), secondary editing,
    // abandoning an unsent draft wave cleanly, and running a full Round 2 regeneration with undo preserved.
    let record = await runner.prepareReskinRun({ template: template('205张让'), reference, userPrompt: '', choice: null, fake: true, design: true });
    record = await runner.generateDesign(record.runId, null, () => {});
    record = await runner.acceptDesign(record.runId);
    record = await runner.drawPose(record.runId, '', null, () => {});
    record = await runner.acceptPose(record.runId);
    record = await runner.generateReskinRun(record.runId, null, () => {});
    record = await runner.setReskinCheckpoint(record.runId, 'preview');
    record = await runner.setReskinCheckpoint(record.runId, 'done');
    assert(record.status === 'done' && record.checkpoint === null && record.completedAt, `done state ${record.status}/${record.checkpoint}/${record.completedAt}`);
    const round1PickTou = record.picks.tou;

    // Jump directly from done to preview, generated, sheets, pose, design, and back to done.
    for (const target of ['preview', 'generated', 'sheets', 'pose', 'design', 'done']) {
      record = await runner.setReskinCheckpoint(record.runId, target);
      if (target === 'done') assert(record.status === 'done' && record.checkpoint === null, 'back to done');
      else assert(record.status === 'waiting' && record.checkpoint === target, `jumped to ${target}: ${record.status}/${record.checkpoint}`);
    }

    // Re-edit Step 3 (sheets): switch partMode -> lays out a new unsent wave without deleting Round 1; abandoning it cleans up pending sheets.
    record = await runner.setReskinCheckpoint(record.runId, 'sheets');
    const nextMode = (record.partMode ?? 'template') === 'free' ? 'template' : 'free';
    record = await runner.setReskinPartMode(record.runId, nextMode);
    assert(record.requests.some((r) => r.kind === 'sheet' && r.status === 'pending' && r.group > 0), 'new unsent wave created');
    assert(record.requests.some((r) => r.kind === 'sheet' && r.status === 'received' && r.group === 0), 'round 1 preserved');
    record = await runner.setReskinCheckpoint(record.runId, 'done');
    assert(!record.requests.some((r) => r.kind === 'sheet' && r.status === 'pending'), 'abandoned draft wave cleaned up on return to done');

    // Re-edit Step 1 (design) -> redraw -> acceptDesign -> Step 2 (pose) -> drawPose -> acceptPose -> Step 3 -> Round 2 generation -> undo -> done.
    record = await runner.setReskinCheckpoint(record.runId, 'design');
    record = await runner.redrawDesign(record.runId, '换个发色', null, () => {});
    const newDesignIdx = record.requests.length - 1;
    record = await runner.acceptDesign(record.runId, newDesignIdx);
    assert(record.checkpoint === 'pose' && record.design === newDesignIdx, 'accepted new design');
    // Before drawing a pose for the new design, pose view shows no pose for this design yet.
    let poseView = await runner.loadReskinRunView(record.runId);
    assert(poseView.poses.length === 0 && !poseView.poseImage, 'new design starts with no pose image');
    record = await runner.drawPose(record.runId, '', null, () => {});
    record = await runner.acceptPose(record.runId);
    assert(record.checkpoint === 'sheets', `after acceptPose: ${record.checkpoint}`);
    record = await runner.generateReskinRun(record.runId, null, () => {});
    assert(record.checkpoint === 'generated' && record.picks.tou !== round1PickTou && record.lastRepaint !== null, `round 2 picked new version (${round1PickTou} -> ${record.picks.tou})`);
    // Both Round 1 and Round 2 versions remain available and 1-click undo restores Round 1 picks.
    const viewAfterRound2 = await runner.loadReskinRunView(record.runId);
    assert(viewAfterRound2.parts.find((p) => p.regionName === 'tou').versions.includes(round1PickTou), 'round 1 version still selectable');
    record = await runner.undoReskinRepaint(record.runId);
    assert(record.picks.tou === round1PickTou, 'undo restored round 1 pick');
    record = await runner.setReskinCheckpoint(record.runId, 'done');
    assert(record.status === 'done', 'finished again');
    await plays('205张让', (await runner.loadReskinRunView(record.runId)).runtime);
  });
  await check('pageRevisitEarlierSteps', async () => {
    await startComposer('205张让');
    const designToggle = await until(() => frame.$('[data-reskin-design-toggle]'), 5000, 'design checkbox');
    if (!designToggle.checked) designToggle.click();
    await passDesignAndPose();
    (await until(() => frame.buttons('开始生成').find((button) => !button.disabled), 30_000, '开始生成 enabled')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    // Finished steps in the step bar jump directly back to that editable step without losing generated work.
    const stepButton = (step) => until(() => { const button = frame.$(`[data-reskin-step-jump="${step}"]`); return button && !button.disabled ? button : null; }, 30_000, `step ${step} clickable`);
    await frame.waitText('生成（等你确认）', 30_000);
    (await stepButton('design')).click();
    await frame.wait('[data-reskin-step="design"] img[alt="三视图"]', 10_000);
    (await stepButton('pose')).click();
    await frame.wait('[data-reskin-step="pose"] img[alt="同姿势图"]', 10_000);
    assert(frame.$('[data-reskin-step="pose"] img[alt="模板姿势"]'), 'compared with the template again');
    (await stepButton('sheets')).click();
    await frame.wait('[data-reskin-step="sheets"] img', 10_000);
    (await stepButton('generated')).click();
    await frame.wait('[data-reskin-step="generated"]', 10_000);
  });
  await check('pageReeditAfterDone', async () => {
    await startComposer('205张让');
    const designToggle = await until(() => frame.$('[data-reskin-design-toggle]'), 5000, 'design checkbox');
    if (!designToggle.checked) designToggle.click();
    const before = await runIds();
    await passDesignAndPose();
    (await enabled('开始生成')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    (await enabled('满意，下一步')).click();
    await frame.wait('[data-reskin-step="preview"]', 60_000);
    (await enabled('满意，完成')).click();
    await frame.wait('[data-reskin-step="done"]', 60_000);
    const run = async () => (await storage.listRuns()).find((entry) => !before.has(entry.runId));
    const stepButton = (step) => until(() => { const button = frame.$(`[data-reskin-step-jump="${step}"]`); return button && !button.disabled ? button : null; }, 30_000, `step ${step} clickable`);
    // All 5 earlier steps are clickable directly from done.
    for (const step of ['design', 'pose', 'sheets', 'generated', 'preview']) {
      assert(await stepButton(step), `done step bar offers ${step}`);
    }
    // Jump to preview -> generated -> sheets -> change partMode -> jump straight back to done without regenerating.
    (await stepButton('preview')).click();
    await frame.wait('[data-reskin-step="preview"]', 30_000);
    assert(frame.$('[data-reskin-repaint]'), 'preview is editable again');
    assert(await stepButton('done'), 'done stays reachable from preview');
    (await stepButton('generated')).click();
    await frame.wait('[data-reskin-step="generated"]', 30_000);
    assert(frame.buttons('返回上一步').length === 1, 'generated has back button');
    (await enabled('返回上一步')).click();
    await frame.wait('[data-reskin-step="sheets"]', 30_000);
    const modeButtons = frame.$$('[data-reskin-step-part-mode] button');
    assert(modeButtons.length === 2 && !modeButtons[0].disabled && !modeButtons[1].disabled, 'can switch part mode on sheets after done');
    const otherMode = modeButtons.find((button) => button.getAttribute('aria-pressed') === 'false');
    otherMode.click();
    await until(() => frame.buttons('重新生成').find((button) => !button.disabled), 30_000, 'relayout produced new unsent wave');
    // Abandoning the unsent draft by clicking done cleans up the pending sheet wave and keeps Round 1 intact.
    (await stepButton('done')).click();
    await frame.wait('[data-reskin-step="done"]', 30_000);
    const afterAbandon = await run();
    assert(afterAbandon.status === 'done' && !afterAbandon.requests.some((r) => r.kind === 'sheet' && r.status === 'pending'), 'abandoned draft wave cleaned up');
    // Now click back to Step 1 (design), redraw design -> draw new pose -> accept -> regenerate Round 2 -> complete again.
    (await stepButton('design')).click();
    await frame.wait('[data-reskin-step="design"] img[alt="三视图"]', 30_000);
    (await enabled('再画一次')).click();
    await until(async () => (await run()).requests.filter((r) => r.kind === 'design' && r.status === 'received').length === 2, 60_000, 'second design drawn');
    (await enabled('满意，下一步')).click();
    await frame.wait('[data-reskin-step="pose"] img[alt="模板姿势"]', 30_000);
    (await enabled('生成同姿势图')).click();
    await frame.wait('[data-reskin-step="pose"] img[alt="同姿势图"]', 60_000);
    (await enabled('满意，下一步')).click();
    await frame.wait('[data-reskin-step="sheets"]', 60_000);
    (await enabled('重新生成')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    await frame.wait('.rs-undo', 30_000);
    const afterRound2 = await run();
    assert(afterRound2.requests.filter((r) => r.kind === 'sheet' && r.status === 'received').length >= 2, 'both sheet waves kept in history');
    (await enabled('满意，下一步')).click();
    await frame.wait('[data-reskin-step="preview"]', 30_000);
    (await enabled('满意，完成')).click();
    await frame.wait('[data-reskin-step="done"]', 30_000);
    assert((await run()).status === 'done', 'completed again after secondary edit');
  });
  await check('pageShowsWeaponRequestCount', async () => {
    await frame.goto('/?reskinFake=1');
    await frame.wait('[data-reskin-template-card]');
    await setDesignChecked(false);
    await setPartModeUi('沿用模板轮廓');
    frame.$('[data-reskin-template-card][data-template-id="506魔神张角"]').click();
    frame.setFile('[data-reskin-reference-input]', referencePng);
    await frame.waitText('不传用模板武器', 5000);
    await frame.waitText('发送 1 次生图请求，约 1 分钟', 5000);
    frame.setFile('[data-reskin-weapon-input]', weaponPng, 'brush.png');
    await frame.wait('[data-reskin-weapon-preview]');
    await frame.waitText('发送 2 次生图请求（部件版 1 次 + 武器 1 次），约 2 分钟', 5000);
    (await frame.waitButton('开始换皮')).click();
    await frame.wait('[data-reskin-step="sheets"]');
    await frame.waitText('将发送 2 次生图请求（部件版 1 次 + 武器 1 次），约 2 分钟', 5000);
  });

  // ---- clothes widened after the pose image ----
  const { decodePng: decode } = await import('/src/modules/reskin/templateFiles.ts');
  const imageOf = async (blob) => decode(new Uint8Array(await blob.arrayBuffer()));
  const ROBE = [180, 60, 170];
  /** A pose image as a model would draw it: the template standing there in other colours, its clothes `distance` px wider between 45 % and 80 % of its height. */
  const widePose = async (runId, background, distance) => {
    await runner.loadReskinRunView(runId); // captures the template picture the user compares with
    const guide = await imageOf(await storage.getBlob(storage.blobKey.guideNoWeapon(runId))), { width, height, rgba } = guide;
    const solid = (x, y) => x >= 0 && y >= 0 && x < width && y < height && rgba[(y * width + x) * 4 + 3] >= 128;
    let top = height, bottom = 0;
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (solid(x, y)) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
    const added = new Uint8Array(width * height);
    for (let y = Math.ceil(top + (bottom - top) * 0.45); y < top + (bottom - top) * 0.8; y += 1) for (let x = 0; x < width; x += 1) if (solid(x, y)) for (const step of [-1, 1]) for (let k = 1; k <= distance && !solid(x + step * k, y); k += 1) if (x + step * k >= 0 && x + step * k < width) added[y * width + x + step * k] = 1;
    return pngBlob(width, height, (x, y) => { const at = y * width + x; return solid(x, y) ? [rgba[at * 4 + 2], Math.min(150, rgba[at * 4 + 1]), rgba[at * 4], 255] : added[at] ? [...ROBE, 255] : [...hexRgb(background), 255]; });
  };
  /** weaponDeps whose pose images have wider clothes and whose parts sheets come back repainted in place. */
  const robeDeps = (distance = 24) => {
    const deps = weaponDeps(), plain = deps.receive;
    deps.distance = distance;
    deps.receive = async (receipt, save) => {
      const kind = receipt.request.outputKind, runId = receipt.request.projectId.slice('reskin-'.length);
      if (kind !== 'reskin-pose' && kind !== 'reskin-sheet') return plain(receipt, save);
      deps.calls.receive += 1;
      const run = await storage.getRun(runId), index = run.requests.findIndex((request) => request.operationId === receipt.generationId);
      const background = receipt.request.parameters.backgroundColor;
      let blob;
      if (kind === 'reskin-pose') blob = await widePose(runId, background, deps.distance);
      else {
        const { fakeRepaintSheet } = await import('/src/modules/reskin/core/fakeRepaint.ts');
        const painted = fakeRepaintSheet(await imageOf(await storage.getBlob(storage.blobKey.sheet(runId, index))), background);
        blob = new Blob([encodeBrowserRgbaPng(painted)], { type: 'image/png' });
      }
      await save({ request: receipt.request, generationId: receipt.generationId, outputIndex: 0, sha256: '', width: 0, height: 0, blob });
    };
    return deps;
  };
  /** Design sheet and pose image approved; waits at ①. */
  const widenedAtSheets = async (deps, input = real205) => {
    let record = await designRun(input, deps);
    record = await runner.acceptDesign(record.runId);
    record = await runner.drawPose(record.runId, '', gptChoice, () => {}, deps);
    return runner.acceptPose(record.runId);
  };
  const slotShape = (record, region) => { const slot = record.requests.filter((r) => r.kind === 'sheet').flatMap((r) => r.plan.slots.map((s) => ({ ...s, scale: r.plan.scale }))).find((s) => s.regionName === region); return [slot.width / slot.scale, slot.height / slot.scale]; };
  const regionSize = (id, region) => { const part = template(id).runtimeSets[0].parts.find((entry) => entry.regionName === region); return [part.region.originalWidth, part.region.originalHeight]; };
  const near = (a, b, tolerance = 1.5) => Math.abs(a[0] - b[0]) <= tolerance && Math.abs(a[1] - b[1]) <= tolerance;

  await check('capturedPoseMatchesThePartMaps', async () => {
    const { poseMaps } = await import('/src/modules/reskin/core/poseGeometry.ts');
    const { readSkel } = await import('/src/modules/reskin/skel/codec.ts');
    const { loadTemplateForReskin } = await import('/src/modules/reskin/templateFiles.ts');
    for (const id of ['205张让', '6025关羽', '501魔神诸葛亮']) {
      const t = template(id), loaded = await loadTemplateForReskin(t), frameOf = await runner.capturePoseFrame(t, []);
      const originals = new Map([...loaded.originals].filter(([, image]) => image));
      let slots = 0;
      for (const { slot, regionName, toGuide } of poseMaps(readSkel(loaded.skeletonBytes), frameOf, originals)) {
        const image = originals.get(regionName); let hit = 0, all = 0, own = 0;
        for (let y = 1; y < image.height; y += 5) for (let x = 1; x < image.width; x += 5) {
          if (image.rgba[(y * image.width + x) * 4 + 3] < 200) continue;
          const [gx, gy] = toGuide(x + 0.5, y + 0.5).map(Math.floor), at = gy * 1024 + gx;
          all += 1; if (gx >= 0 && gy >= 0 && gx < 1024 && gy < 1024 && frameOf.guide.rgba[at * 4 + 3] >= 100) { hit += 1; if (frameOf.slotAt[at] === slot + 1) own += 1; }
        }
        if (all < 20) continue;
        slots += 1;
        assert(hit / all >= 0.97, `${id}/${regionName}: ${(100 * hit / all).toFixed(1)} %`);
        // Each slot's own pixels carry its number wherever nothing lies in front of it.
        if (regionName === 'tou') assert(own / all > 0.8, `${id}/${regionName}: ${(100 * own / all).toFixed(1)} % its own`);
      }
      assert(slots > 10, `${id}: ${slots} slots`);
    }
  });
  let robeRunId = '';
  await check('widenedRunReachesTheOutput', async () => {
    const deps = robeDeps();
    let record = await widenedAtSheets(deps);
    assert(record.checkpoint === 'sheets' && record.widen?.enabled && record.widen.reason === 'ok', `widen ${JSON.stringify(record.widen && { ...record.widen, idle: undefined })}`);
    const parts = Object.keys(record.widen.parts);
    assert(parts.length >= 4 && parts.includes('yxiaobi') && !parts.some((name) => ['tou', 'yshou11', 'zshou', 'youjiao', 'zuojiao', 'fuchen1'].includes(name)), `${parts}`);
    const sent = deps.calls.start;
    // ① shows the wider pieces before anything is paid for.
    for (const name of parts) assert(near(slotShape(record, name), [record.widen.parts[name].width, record.widen.parts[name].height], 2), `${name} on the sheet: ${slotShape(record, name)}`);
    assert(near(slotShape(record, 'yshou'), regionSize('205张让', 'yshou'), 2), 'a hand keeps its size');
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    assert(record.status === 'waiting' && record.checkpoint === 'generated', `${record.status}/${record.checkpoint} ${record.errorCode}`);
    assert(deps.calls.start - sent === record.requests.filter((r) => r.kind === 'sheet' || r.kind === 'weapon').length, 'no extra request');
    const view = await runner.loadReskinRunView(record.runId);
    assert(view.runtime.skeleton && view.runtime.atlasText, 'a rewritten skeleton');
    await plays('205张让', view.runtime);
    const { parseAtlasText } = await import('/src/modules/reskin/core/atlasWrite.ts');
    const regions = new Map(parseAtlasText(view.runtime.atlasText).pages.flatMap((page) => page.regions.map((region) => [region.name, region])));
    for (const name of parts) { const region = regions.get(name), want = record.widen.parts[name]; assert(region.packedWidth >= want.width && region.packedHeight >= want.height, `${name} in the atlas: ${region.packedWidth}×${region.packedHeight}`); }
    const zip = await zipOf(record.runId);
    assert(!same(zip['enemy_0205.skel.bytes'], await templateFile('205张让', 'export/enemy_0205.skel.bytes')), 'the download has the rewritten skeleton');
    const manifest = JSON.parse(new TextDecoder().decode(zip['manifest.json']));
    assert(manifest.widen?.enabled && Object.keys(manifest.widen.parts).length === parts.length, 'manifest');
    robeRunId = record.runId;
  });
  await check('originalVersionKeepsTheTemplateShape', async () => {
    assert(robeRunId, 'needs widenedRunReachesTheOutput');
    const { readSkel, refString } = await import('/src/modules/reskin/skel/codec.ts');
    const meshOf = (bytes, region) => { const doc = readSkel(bytes); return doc.skins.flatMap((skin) => skin.slots.flatMap((group) => group.entries)).find((entry) => refString(doc, entry.attachment.path ?? 0) === region || refString(doc, entry.attachment.name) === region || refString(doc, entry.key) === region).attachment; };
    const plain = await templateFile('205张让', 'export/enemy_0205.skel.bytes');
    const before = await runner.loadReskinRunView(robeRunId);
    assert(JSON.stringify(meshOf(before.runtime.skeleton, 'yxiaobi')) !== JSON.stringify(meshOf(plain, 'yxiaobi')), 'the sleeve is wider to begin with');
    const chosen = before.parts.find((part) => part.regionName === 'yxiaobi').current;
    await runner.chooseReskinPartVersion(robeRunId, 'yxiaobi', -1);
    const view = await runner.loadReskinRunView(robeRunId);
    assert(JSON.stringify(meshOf(view.runtime.skeleton, 'yxiaobi')) === JSON.stringify(meshOf(plain, 'yxiaobi')), 'the template sleeve has the template mesh');
    const thumb = await imageOf(view.parts.find((part) => part.regionName === 'yxiaobi').thumb);
    assert(JSON.stringify([thumb.width, thumb.height]) === JSON.stringify(regionSize('205张让', 'yxiaobi')), `原版 is the template's picture: ${thumb.width}×${thumb.height}`);
    await plays('205张让', view.runtime);
    await runner.chooseReskinPartVersion(robeRunId, 'yxiaobi', chosen);
    const back = await runner.loadReskinRunView(robeRunId);
    assert(same(back.runtime.skeleton, before.runtime.skeleton) && back.runtime.atlasText === before.runtime.atlasText, 'and back again');
  });
  await check('widenedPartsRepaintWider', async () => {
    assert(robeRunId, 'needs widenedRunReachesTheOutput');
    const outcome = await runner.repaintReskinParts(robeRunId, { regions: ['yxiaobi'], note: '改成红色', choice: gptChoice }, () => {}, robeDeps());
    assert(outcome.errorCode === null, `${outcome.errorCode}`);
    const index = outcome.record.requests.length - 1, want = outcome.record.widen.parts.yxiaobi, request = outcome.record.requests[index];
    assert(near([request.plan.slots[0].width / request.plan.scale, request.plan.slots[0].height / request.plan.scale], [want.width, want.height], 2), 'the redraw is laid out at the wider size');
    const version = await imageOf(await storage.getBlob(storage.blobKey.version(robeRunId, index, 'yxiaobi')));
    assert(version.width === want.width && version.height === want.height, `${version.width}×${version.height}`);
    await plays('205张让', (await runner.loadReskinRunView(robeRunId)).runtime);
  });
  await check('reloadedRunKeepsItsWidening', async () => {
    assert(robeRunId, 'needs widenedRunReachesTheOutput');
    const before = await runner.loadReskinRunView(robeRunId), chosen = before.parts.find((part) => part.regionName === 'shen').current;
    // Another page load: nothing is in memory, everything comes from the record.
    await frame.goto('/');
    const fresh = await frame.import('/src/modules/reskin/runner.ts');
    await fresh.chooseReskinPartVersion(robeRunId, 'shen', -1);
    await fresh.chooseReskinPartVersion(robeRunId, 'shen', chosen);
    const after = await fresh.loadReskinRunView(robeRunId);
    assert(same([...after.runtime.skeleton], [...before.runtime.skeleton]) && after.runtime.atlasText === before.runtime.atlasText, 'the same output');
    const pages = async (view) => Promise.all(Object.values(view.runtime.pages).map(async (blob) => new Uint8Array(await blob.arrayBuffer())));
    const [a, b] = [await pages(before), await pages(after)];
    assert(a.length === b.length && a.every((page, index) => same([...page], [...b[index]])), 'the same pages');
  });
  await check('widenToggleOffKeepsTheTemplateOutline', async () => {
    const deps = robeDeps();
    let record = await widenedAtSheets(deps);
    const names = Object.keys(record.widen.parts), sent = deps.calls.start, requests = record.requests.length;
    record = await runner.setReskinWiden(record.runId, false);
    assert(record.checkpoint === 'sheets' && record.widen.enabled === false && deps.calls.start === sent, 'laid out again, nothing sent');
    assert(record.requests.filter((r) => r.kind === 'design' || r.kind === 'pose').length === 2, 'the paid pictures stay');
    for (const name of names) assert(near(slotShape(record, name), regionSize('205张让', name), 2), `${name}: ${slotShape(record, name)}`);
    record = await runner.setReskinWiden(record.runId, true);
    assert(record.widen.enabled && record.requests.length === requests && near(slotShape(record, names[0]), [record.widen.parts[names[0]].width, record.widen.parts[names[0]].height], 2), 'and on again');
    record = await runner.setReskinWiden(record.runId, false);
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    const { readSkel, refString } = await import('/src/modules/reskin/skel/codec.ts');
    const hulls = (bytes) => { const doc = readSkel(bytes); return doc.skins.flatMap((skin) => skin.slots.flatMap((group) => group.entries.filter((entry) => entry.attachment.type === 'mesh' && refString(doc, entry.key) !== 'fuchen1').map((entry) => `${group.slot}/${refString(doc, entry.key)}:${entry.attachment.hullLength}:${entry.attachment.uvs.length}`))).join(' '); };
    const view = await runner.loadReskinRunView(record.runId), plain = hulls(await templateFile('205张让', 'export/enemy_0205.skel.bytes'));
    assert(hulls(view.runtime.skeleton) === plain, 'only the weapon differs from the template skeleton');
    let refused = '';
    try { await runner.setReskinWiden(record.runId, true); } catch (error) { refused = error.message; }
    assert(refused === 'RESKIN_RUN_NOT_READY', `after generating: ${refused}`);
  });
  await check('newPoseImageReplacesTheWidening', async () => {
    const deps = robeDeps(34);
    let record = await widenedAtSheets(deps);
    const first = record.widen.parts;
    record = await runner.backToPose(record.runId);
    assert(!record.widen, 'the widening goes with its pose image');
    assert(!(await storage.listBlobKeys(record.runId)).some((key) => key.includes(':widened:')), 'and so do its pictures');
    deps.distance = 0;
    record = await runner.drawPose(record.runId, '', gptChoice, () => {}, deps);
    record = await runner.acceptPose(record.runId);
    assert(record.widen.reason === 'none-needed' && record.widen.enabled === false && Object.keys(record.widen.parts).length === 0, JSON.stringify({ ...record.widen, idle: undefined }));
    for (const name of Object.keys(first)) assert(near(slotShape(record, name), regionSize('205张让', name), 2), name);
  });
  await check('unmatchedPoseKeepsTheTemplateOutline', async () => {
    // weaponDeps answers the pose request with plain background: nobody is there to compare with.
    const record = await widenedAtSheets(weaponDeps());
    assert(record.checkpoint === 'sheets' && record.widen.reason === 'pose-mismatch' && !record.widen.enabled, JSON.stringify({ ...record.widen, idle: undefined }));
    assert(near(slotShape(record, 'yxiaobi'), regionSize('205张让', 'yxiaobi'), 2), 'the template outline');
  });
  await check('offlineRunShowsTheWidening', async () => {
    let record = await runner.prepareReskinRun({ template: template('205张让'), reference, userPrompt: '', choice: null, fake: true, design: true });
    record = await runner.generateDesign(record.runId, null, () => {});
    record = await runner.acceptDesign(record.runId);
    record = await runner.drawPose(record.runId, '', null, () => {});
    record = await runner.acceptPose(record.runId);
    assert(record.widen.reason === 'ok' && Object.keys(record.widen.parts).length >= 3, JSON.stringify({ ...record.widen, idle: undefined }));
    record = await runner.generateReskinRun(record.runId, null, () => {});
    assert(record.checkpoint === 'generated', `${record.status} ${record.errorCode}`);
    await plays('205张让', (await runner.loadReskinRunView(record.runId)).runtime);
  });

  /** A design sheet and a pose image with wider clothes, as the user might bring them from elsewhere. */
  const ownPictures = async () => {
    let record = await runner.prepareReskinRun({ template: template('205张让'), reference, userPrompt: '', choice: null, fake: true, design: true });
    record = await runner.generateDesign(record.runId, null, () => {});
    const design = await storage.getBlob(storage.blobKey.result(record.runId, 0));
    record = await runner.acceptDesign(record.runId);
    const pose = await widePose(record.runId, '#21d921', 24);
    await runner.deleteReskinRun(record.runId);
    return { design, pose };
  };
  /** robeDeps that also note whether every request it is asked for fits the shapes the Host accepts. */
  const shapeCheckedDeps = async () => {
    const { fitsReskinShape } = await import('/src/modules/workflow-generation/reskinReferenceShapes.ts');
    const deps = robeDeps(), prepare = deps.prepare;
    deps.shapes = [];
    deps.prepare = async (input) => { deps.shapes.push({ kind: input.outputKind, roles: input.references.map((entry) => `${entry.roles[0]}/${entry.sourceKind}`), fits: fitsReskinShape(input.outputKind, input.references) }); return prepare(input); };
    return deps;
  };
  await check('ownDesignAndPoseAreTakenAsApproved', async () => {
    const { design, pose } = await ownPictures(), deps = await shapeCheckedDeps();
    let record = await runner.prepareReskinRun({ ...real205, designSheet: design, poseImage: pose });
    assert(record.checkpoint === 'sheets' && deps.calls.start === 0, 'waits at ①, nothing sent');
    assert(record.requests.filter((r) => r.uploaded).map((r) => `${r.kind}:${r.status}:${r.operationId}`).join() === 'design:received:null,pose:received:null', JSON.stringify(record.requests.map((r) => r.kind)));
    assert(record.requests[record.pose].design === record.design, 'the pose image goes with the design sheet');
    assert(record.widen.reason === 'ok' && record.widen.enabled && record.widen.limit === 0.35 && Object.keys(record.widen.parts).length >= 3, JSON.stringify({ ...record.widen, idle: undefined }));
    assert(runner.widenChoiceOf(record) === 'pose', 'widened after the pose image');
    let refused = '';
    try { await runner.backToPose(record.runId); } catch (error) { refused = error.message; }
    assert(refused === 'RESKIN_RUN_NOT_READY', `no pose step to go back to: ${refused}`);
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    assert(record.checkpoint === 'generated' && deps.calls.start === 2, `${record.status}/${record.checkpoint}/${record.errorCode}, ${deps.calls.start} sent`);
    assert(deps.shapes.every((entry) => entry.fits), JSON.stringify(deps.shapes));
    assert(deps.shapes.find((entry) => entry.kind === 'reskin-sheet').roles.join() === 'reskin-parts-sheet/composed,reskin-pose-image/generated,reskin-design-sheet/generated', JSON.stringify(deps.shapes));
    await plays('205张让', (await runner.loadReskinRunView(record.runId)).runtime);
    const manifest = JSON.parse(new TextDecoder().decode((await zipOf(record.runId))['manifest.json']));
    assert(manifest.requests.filter((r) => r.uploaded).length === 2 && manifest.widen.mode === 'pose' && manifest.widen.limit === 0.35, JSON.stringify(manifest.widen));
  });
  await check('ownPoseAloneOrTwiceFitsTheShapes', async () => {
    const { pose } = await ownPictures();
    // A pose image alone: the character picture stands in for the design sheet.
    let deps = await shapeCheckedDeps(), record = await runner.prepareReskinRun({ ...real205, poseImage: pose });
    assert(record.design == null && record.pose != null && record.widen.reason === 'ok', JSON.stringify({ design: record.design, pose: record.pose, reason: record.widen?.reason }));
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    assert(record.checkpoint === 'generated' && deps.shapes.every((entry) => entry.fits), JSON.stringify(deps.shapes));
    assert(deps.shapes.find((entry) => entry.kind === 'reskin-sheet').roles.join() === 'reskin-parts-sheet/composed,reskin-pose-image/generated,reskin-design-sheet/generated', JSON.stringify(deps.shapes));
    // The character picture given again as pose image and design sheet: neither is sent twice.
    deps = await shapeCheckedDeps(); record = await runner.prepareReskinRun({ ...real205, reference: pose, designSheet: pose, poseImage: pose });
    assert(record.design == null, 'a design sheet that is the character picture is left out');
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    assert(record.checkpoint === 'generated' && deps.shapes.every((entry) => entry.fits), JSON.stringify(deps.shapes));
  });
  await check('ownPoseOfAnotherShapeLinesUp', async () => {
    const { pose } = await ownPictures(), image = await imageOf(pose);
    const { readRect } = await import('/src/modules/reskin/core/image.ts');
    const cut = readRect(image, 0, 120, image.width, image.height - 240);
    let record = await runner.prepareReskinRun({ ...real205, poseImage: new Blob([encodeBrowserRgbaPng(cut)], { type: 'image/png' }) });
    const stored = await imageOf(await storage.getBlob(storage.blobKey.result(record.runId, record.pose)));
    assert(stored.width === stored.height, `${stored.width}x${stored.height}`);
    assert(record.widen.reason === 'ok' && Object.keys(record.widen.parts).length >= 3, JSON.stringify({ ...record.widen, idle: undefined }));
  });
  await check('unmatchedOwnPoseCanWidenAllRound', async () => {
    let record = await runner.prepareReskinRun({ ...real205, poseImage: pngBlob(400, 600, () => [33, 217, 33, 255]) });
    assert(record.widen.reason === 'pose-mismatch' && runner.widenChoiceOf(record) === 'even', JSON.stringify({ ...record.widen, idle: undefined }));
    record = await runner.setReskinWiden(record.runId, true);
    assert(record.widen.mode === 'even' && record.widen.enabled && record.widen.limit === 0.15 && Object.keys(record.widen.parts).length >= 5, JSON.stringify({ ...record.widen, idle: undefined }));
  });
  await check('withoutPoseClothesWidenAllRound', async () => {
    const deps = await shapeCheckedDeps();
    let record = await runner.prepareReskinRun(real205);
    assert(!record.widen && runner.widenChoiceOf(record) === 'even', 'offered without a pose image');
    const plans = JSON.stringify(record.requests.map((r) => r.plan));
    record = await runner.setReskinWiden(record.runId, { limit: 0.2 });
    assert(record.widen.mode === 'even' && !record.widen.enabled && record.widen.limit === 0.2 && JSON.stringify(record.requests.map((r) => r.plan)) === plans, 'off, only the share is kept');
    record = await runner.setReskinWiden(record.runId, { enabled: true });
    const names = Object.keys(record.widen.parts);
    assert(record.widen.enabled && record.widen.limit === 0.2 && names.length >= 5, JSON.stringify({ ...record.widen, idle: undefined }));
    for (const name of names) { const [w, h] = regionSize('205张让', name), [sw, sh] = slotShape(record, name); assert(sw > w + 2 && sh > h + 2, `${name}: ${sw}x${sh} for ${w}x${h}`); }
    const at20 = slotShape(record, names[0]);
    record = await runner.setReskinWiden(record.runId, { limit: 0.5 });
    assert(slotShape(record, names[0])[0] > at20[0] + 4 && record.widen.limit === 0.5, `${slotShape(record, names[0])} after ${at20}`);
    record = await runner.setReskinWiden(record.runId, false);
    assert(!record.widen.enabled && near(slotShape(record, names[0]), regionSize('205张让', names[0]), 2), 'off again: the template outline');
    assert(!(await storage.listBlobKeys(record.runId)).some((key) => key.includes(':widened:')), 'and its pictures go');
    record = await runner.setReskinWiden(record.runId, true);
    assert(record.widen.enabled && record.widen.limit === 0.5, 'on again at the same share');
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    assert(record.checkpoint === 'generated' && deps.shapes.every((entry) => entry.fits), `${record.status}/${record.errorCode} ${JSON.stringify(deps.shapes)}`);
    const view = await runner.loadReskinRunView(record.runId);
    assert(view.runtime.skeleton && view.runtime.atlasText, 'the output has the wider parts');
    await plays('205张让', view.runtime);
    let refused = '';
    try { await runner.setReskinWiden(record.runId, { limit: 0.3 }); } catch (error) { refused = error.message; }
    assert(refused === 'RESKIN_RUN_NOT_READY', `after generating: ${refused}`);
  });
  await check('poseWideningTakesTheUsersShare', async () => {
    // A robe far wider than any share: each part stops at its share, or where its neighbour's cloth begins.
    const area = (record) => record.requests.filter((r) => r.kind === 'sheet').flatMap((r) => r.plan.slots.map((slot) => (slot.width / r.plan.scale) * (slot.height / r.plan.scale))).reduce((sum, value) => sum + value, 0);
    let record = await widenedAtSheets(robeDeps(200));
    const at35 = area(record), parts35 = record.widen.parts;
    record = await runner.setReskinWiden(record.runId, { limit: 1 });
    const at100 = area(record);
    assert(record.widen.reason === 'ok' && record.widen.limit === 1 && at100 > at35 * 1.05, `${at35} → ${at100}`);
    for (const [name, placement] of Object.entries(record.widen.parts)) assert(!parts35[name] || placement.width * placement.height >= parts35[name].width * parts35[name].height, name);
    record = await runner.setReskinWiden(record.runId, { limit: 0.05 });
    assert(record.widen.reason === 'ok' && record.widen.limit === 0.05 && area(record) < at35, `${at35} → ${area(record)}`);
    record = await runner.setReskinWiden(record.runId, { enabled: false, limit: 0.35 });
    assert(!record.widen.enabled && record.widen.limit === 0.35, 'off at 35 %');
    record = await runner.setReskinWiden(record.runId, true);
    assert(Math.abs(area(record) - at35) < at35 * 0.01, `back to ${at35}: ${area(record)}`);
  });
  await check('pageTakesOwnPicturesAndTheShare', async () => {
    const { pose } = await ownPictures();
    await frame.goto('/?reskinFake=1');
    await frame.wait('[data-reskin-template-card]');
    frame.$('[data-reskin-template-card][data-template-id="205张让"]').click();
    frame.setFile('[data-reskin-reference-input]', referencePng);
    frame.setFile('[data-reskin-own-input="pose"]', new Uint8Array(await pose.arrayBuffer()), 'pose.png');
    await frame.wait('[data-reskin-own-preview="pose"]', 5000);
    await frame.waitText('照你的同姿势图，先给你看部件版', 5000);
    (await until(() => frame.buttons('开始换皮').find((button) => !button.disabled), 5000, 'start enabled')).click();
    await frame.wait('[data-reskin-step="sheets"] [data-reskin-widen="pose"]', 60_000);
    assert(frame.$('[data-reskin-widen-toggle]').checked && frame.$('[data-reskin-growth]').value === '35', 'on, at 35 %');
    assert(frame.buttons('返回修改').length === 1 && frame.buttons('返回同姿势图').length === 0, 'no pose step to go back to');
    frame.setValue(frame.$('[data-reskin-growth]'), '60');
    (await frame.waitButton('应用')).click();
    // Worked out again for some seconds: the page says so meanwhile, and stops saying it once the sheets are laid out.
    assert((await frame.wait('[data-reskin-working]', 5000)).textContent.includes('正在重新计算'), 'says it is working');
    await frame.waitText('每个最多 60%', 60_000);
    await frame.gone('[data-reskin-working]', 10_000);
    // Without a pose image: 衣服加宽 all round.
    (await frame.waitButton('返回修改')).click();
    await frame.gone('[data-reskin-step="sheets"]', 10_000);
    frame.$('[aria-label="移除同姿势图"]').click();
    await frame.gone('[data-reskin-own-preview="pose"]', 5000);
    (await until(() => frame.buttons('开始换皮').find((button) => !button.disabled), 5000, 'start enabled')).click();
    await frame.wait('[data-reskin-step="sheets"] [data-reskin-widen="even"]', 60_000);
    assert(!frame.$('[data-reskin-widen-toggle]').checked && frame.$('[data-reskin-growth]').value === '15', 'off, at 15 %');
    await frame.waitText('没有同姿势图，', 5000);
    frame.$('[data-reskin-widen-toggle]').click();
    await frame.waitText('四周各加宽了 15%', 60_000);
    frame.setValue(frame.$('[data-reskin-growth]'), '150');
    (await frame.waitButton('应用')).click();
    await frame.waitText('四周各加宽了 100%', 60_000);
    // With 先生成设定图 the boxes are not offered.
    (await frame.waitButton('返回修改')).click();
    await frame.gone('[data-reskin-step="sheets"]', 10_000);
    frame.$('[data-reskin-design-toggle]').click();
    await frame.gone('[data-reskin-own-early]', 5000);
  });

  /** deps whose nth paid request of one kind fails or waits for a cancel; everything else goes through. */
  const troubledDeps = (kind, how, nth = 1) => {
    const deps = robeDeps(), start = deps.start, get = deps.get; let seen = 0; const troubled = new Set();
    deps.start = async (request) => {
      if (request.outputKind === kind && (seen += 1) === nth) {
        if (how === 'refused') { deps.calls.start += 1; throw Object.assign(new Error('WORKFLOW_PROVIDER_FAILED'), { outcomeKnown: true }); }
        troubled.add(request.operationId);
      }
      return start(request);
    };
    deps.get = async (operationId) => { const receipt = await get(operationId); return troubled.has(operationId) ? { ...receipt, status: receipt.cancelledByUser ? 'cancelled' : how === 'failed' ? 'failed' : 'generating', errorCode: how === 'failed' ? 'WORKFLOW_PROVIDER_FAILED' : null } : receipt; };
    return deps;
  };
  await check('failedSheetKeepsThePaidPictures', async () => {
    for (const how of ['refused', 'failed']) {
      let record = await widenedAtSheets(robeDeps());
      const { design, pose } = record;
      record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, troubledDeps('reskin-sheet', how));
      assert(record.status === 'waiting' && record.checkpoint === 'sheets' && record.design === design && record.pose === pose && record.errorCode === 'WORKFLOW_PROVIDER_FAILED', `${how}: ${record.status}/${record.checkpoint}/${record.errorCode}`);
      // It can be sent again, switched, or taken back to the pose image.
      record = await runner.setReskinWiden(record.runId, false);
      record = await runner.setReskinWiden(record.runId, true);
      const deps = robeDeps();
      record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
      assert(record.checkpoint === 'generated' && !record.errorCode && deps.calls.start === 2, `${how}: ${record.status}/${record.checkpoint}, ${deps.calls.start} sent`);
    }
  });
  await check('cancelledSheetKeepsThePaidPictures', async () => {
    let record = await widenedAtSheets(robeDeps());
    const runId = record.runId, deps = troubledDeps('reskin-sheet', 'waits');
    const running = runner.generateReskinRun(runId, gptChoice, () => {}, deps);
    await waitFor(() => deps.calls.get >= 1);
    await runner.cancelReskinRun(runId, deps);
    record = await running;
    assert(record.status === 'waiting' && record.checkpoint === 'sheets' && record.pose != null && record.errorCode === 'RESKIN_GENERATION_CANCELLED', `${record.status}/${record.checkpoint}/${record.errorCode}`);
    record = await runner.backToPose(runId);
    assert(record.checkpoint === 'pose' && (await runner.loadReskinRunView(runId)).poseImage, 'and the pose image is still there');
  });
  await check('failedSecondSheetKeepsTheFirst', async () => {
    // 主角2 needs more than one parts sheet; the run has no design sheet.
    const prepared = await runner.prepareReskinRun({ ...real205, template: template('主角2') });
    const sheets = prepared.requests.filter((r) => r.kind === 'sheet').length;
    assert(sheets >= 2, `${sheets} sheets`);
    let record = await runner.generateReskinRun(prepared.runId, gptChoice, () => {}, troubledDeps('reskin-sheet', 'failed', 2));
    assert(record.status === 'waiting' && record.checkpoint === 'sheets' && record.requests[0].status === 'received' && record.requests[1].status === 'pending', `${record.status}/${record.checkpoint} ${record.requests.map((r) => r.status)}`);
    const deps = robeDeps(), left = record.requests.filter((r) => r.status === 'pending').length;
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    assert(record.checkpoint === 'generated' && deps.calls.start === left, `${record.status}/${record.checkpoint}, ${deps.calls.start} of ${left} sent`);
  });
  await check('failureFoundAfterReloadKeepsThePaidPictures', async () => {
    let record = await widenedAtSheets(robeDeps());
    const index = record.requests.findIndex((r) => r.kind === 'sheet');
    record.requests[index] = { ...record.requests[index], status: 'sent', operationId: 'op-gone' };
    await storage.saveRun({ ...record, status: 'generating', checkpoint: 'generated' });
    const deps = robeDeps();
    deps.get = async () => { deps.calls.get += 1; return { status: 'failed', errorCode: 'WORKFLOW_PROVIDER_FAILED', outputs: [] }; };
    const [after] = await runner.resumePendingRuns(deps);
    assert(after.runId === record.runId && after.status === 'waiting' && after.checkpoint === 'sheets' && after.requests[index].status === 'pending' && !after.requests[index].operationId && deps.calls.start === 0, `${after.status}/${after.checkpoint} ${after.requests[index].status}`);
    await runner.discardPreparedRun(record.runId);
  });
  await check('unreadableSheetCanBeSentAgain', async () => {
    let record = await widenedAtSheets(robeDeps());
    const deps = robeDeps(), receive = deps.receive;
    deps.receive = async (receipt, save) => (receipt.request.outputKind === 'reskin-sheet' ? save({ outputIndex: 0, blob: new Blob(['not a picture'], { type: 'image/png' }) }) : receive(receipt, save));
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    assert(record.status === 'waiting' && record.checkpoint === 'sheets' && record.errorCode === 'RESKIN_RESULT_UNREADABLE', `${record.status}/${record.checkpoint}/${record.errorCode}`);
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, robeDeps());
    assert(record.checkpoint === 'generated', `${record.status}/${record.checkpoint}/${record.errorCode}`);
  });
  await check('leavingADesignKeepsIt', async () => {
    const record = await designRun(real205, weaponDeps());
    await runner.discardPreparedRun(record.runId);
    const kept = await storage.getRun(record.runId);
    assert(kept?.status === 'waiting' && kept.checkpoint === 'design' && (await runner.loadReskinRunView(record.runId)).designSheet, `${kept?.status}/${kept?.checkpoint}`);
  });
  await check('anotherTabsChoiceIsFollowed', async () => {
    // Tab 1 laid the wider parts out and still has them in memory; tab 2 switches the widening off.
    const record = await widenedAtSheets(robeDeps()), names = Object.keys(record.widen.parts);
    await frame.goto('/');
    const other = await frame.import('/src/modules/reskin/runner.ts');
    await other.setReskinWiden(record.runId, false);
    const after = await runner.generateReskinRun(record.runId, gptChoice, () => {}, robeDeps());
    const index = after.requests.findIndex((r) => r.kind === 'sheet');
    for (const name of names) { const version = await imageOf(await storage.getBlob(storage.blobKey.version(record.runId, index, name))); assert(JSON.stringify([version.width, version.height]) === JSON.stringify(regionSize('205张让', name)), `${name}: ${version.width}×${version.height}`); }
    await plays('205张让', (await runner.loadReskinRunView(record.runId)).runtime);
  });
  await check('picturesAndRecordAreSavedTogether', async () => {
    const record = await runner.prepareReskinRun({ ...real205, design: true }), key = storage.blobKey.sheet(record.runId, 0);
    await storage.putBlob(key, new Blob(['old']));
    let failed = false;
    // The second entry cannot be stored, so neither may be the first or the record.
    try { await storage.saveRunWith({ ...record, userPrompt: 'new' }, [[key, new Blob(['new'])], [storage.blobKey.sheet(record.runId, 1), () => {}]]); } catch { failed = true; }
    assert(failed && await (await storage.getBlob(key)).text() === 'old' && (await storage.getRun(record.runId)).userPrompt === record.userPrompt, 'all or nothing');
    await storage.saveRunWith({ ...record, userPrompt: 'new' }, [[key, null]]);
    assert(!(await storage.getBlob(key)) && (await storage.getRun(record.runId)).userPrompt === 'new', 'null deletes');
  });
  await check('widerPartsCountInTheRedrawCost', async () => {
    let record = await widenedAtSheets(robeDeps());
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, robeDeps());
    const view = await runner.loadReskinRunView(record.runId);
    for (const [name, want] of Object.entries(record.widen.parts)) { const part = view.parts.find((entry) => entry.regionName === name); assert(part.width === want.width && part.height === want.height, `${name}: ${part.width}×${part.height} instead of ${want.width}×${want.height}`); }
  });
  await check('olderDesignAndPoseCanBeChosen', async () => {
    const deps = robeDeps();
    let record = await designRun(real205, deps);
    record = await runner.redrawDesign(record.runId, '', gptChoice, () => {}, deps);
    assert(JSON.stringify((await runner.loadReskinRunView(record.runId)).designs.map((entry) => entry.index)) === '[0,1]', 'both design sheets are offered');
    record = await runner.acceptDesign(record.runId, 0);
    record = await runner.drawPose(record.runId, '', gptChoice, () => {}, deps);
    deps.distance = 0;
    record = await runner.drawPose(record.runId, '', gptChoice, () => {}, deps);
    const view = await runner.loadReskinRunView(record.runId);
    assert(JSON.stringify(view.poses.map((entry) => entry.index)) === '[2,3]' && view.poses.every((entry) => entry.image.size > 0), JSON.stringify(view.poses.map((entry) => entry.index)));
    let refused = '';
    try { await runner.acceptPose(record.runId, 1); } catch (error) { refused = error.message; }
    assert(refused === 'RESKIN_RUN_NOT_READY', `a design sheet is no pose image: ${refused}`);
    record = await runner.acceptPose(record.runId, 2);
    assert(record.pose === 2 && record.design === 0 && record.widen.reason === 'ok', `${record.pose} ${record.widen.reason}`);
    assert((await runner.loadReskinRunView(record.runId)).designSheet.size === (await storage.getBlob(storage.blobKey.result(record.runId, 0))).size, 'the chosen design sheet is the one shown from then on');
  });
  await check('zipHoldsNoUnsentSheets', async () => {
    const deps = robeDeps();
    let record = await widenedAtSheets(deps);
    record = await runner.backToPose(record.runId);
    assert(!(await storage.listBlobKeys(record.runId)).some((key) => key.includes(':sheet:')), 'the unsent parts sheets are gone');
  });
  await check('pageKeepsTheRunWhenASheetFails', async () => {
    await startComposer('205张让');
    (await until(() => frame.$('[data-reskin-design-toggle]'), 5000, 'design checkbox')).click();
    const before = await runIds();
    await passDesignAndPose();
    const run = (await storage.listRuns()).find((entry) => !before.has(entry.runId));
    await frame.waitText(/衣服跟着变宽/u);
    // As the page finds it after a refused request: back at ①, nothing lost.
    await storage.saveRun({ ...run, errorCode: 'WORKFLOW_PROVIDER_FAILED' });
    await frame.goto('/?reskinFake=1');
    (await until(() => frame.$$('[data-reskin-recent] button').find((button) => button.textContent.includes('等你确认')), 30_000, 'the run in the list')).click();
    await frame.wait('[data-reskin-step="sheets"] img', 30_000);
    await frame.waitText('已经画好的图都还在，点「开始生成」只发剩下的');
    assert((await until(() => frame.$('[data-reskin-widen-toggle]'), 10_000, 'toggle')) && frame.buttons('返回同姿势图').length === 1, 'still adjustable: nothing was sent');
    // Once a sheet came back, its outlines are fixed.
    const sheet = run.requests.findIndex((r) => r.kind === 'sheet');
    await storage.saveRun({ ...run, errorCode: 'RESKIN_GENERATION_INTERRUPTED', requests: run.requests.map((r, index) => (index === sheet ? { ...r, status: 'received', operationId: 'op-1' } : r)) });
    await frame.goto('/?reskinFake=1');
    (await until(() => frame.$$('[data-reskin-recent] button').find((button) => button.textContent.includes('等你确认')), 30_000, 'the run in the list')).click();
    await frame.wait('[data-reskin-step="sheets"] img', 30_000);
    await frame.waitText(/照同姿势图加宽了 \d+ 个部件/u);
    assert(!frame.$('[data-reskin-widen-toggle]') && frame.buttons('返回同姿势图').length === 0, 'no switch that could only fail');
    await runner.discardPreparedRun(run.runId);
  });
  await check('pageChoosesAmongTheDrawnPictures', async () => {
    await startComposer('205张让');
    (await until(() => frame.$('[data-reskin-design-toggle]'), 5000, 'design checkbox')).click();
    const before = await runIds(), run = async () => (await storage.listRuns()).find((entry) => !before.has(entry.runId));
    (await enabled('生成三视图')).click();
    await frame.wait('[data-reskin-step="design"] img[alt="三视图"]', 60_000);
    assert(frame.buttons('第 1 张').length === 0, 'nothing to choose with one picture');
    (await enabled('再画一次')).click();
    const first = await until(() => frame.buttons('第 1 张').find((button) => !button.disabled), 60_000, '第 1 张');
    assert(frame.buttons('第 2 张')[0].getAttribute('aria-pressed') === 'true', 'the newest is shown');
    const shown = () => frame.$('[data-reskin-step="design"] img[alt="三视图"]')?.src;
    assert(shown() && !frame.doc.body.innerText.includes('三视图没有画成'), 'never says the sheet is missing while its address is made');
    await sleep(300);
    const newest = shown();
    first.click();
    await until(() => shown() !== newest, 5000, 'the older picture');
    (await enabled('满意，下一步')).click();
    await frame.wait('[data-reskin-step="pose"]', 30_000);
    assert((await run()).design === 0, `the chosen design sheet is used: ${(await run()).design}`);
    (await enabled('生成同姿势图')).click();
    await frame.wait('[data-reskin-step="pose"] img[alt="同姿势图"]', 60_000);
    (await enabled('再画一次')).click();
    (await until(() => frame.buttons('第 1 张').find((button) => !button.disabled), 60_000, 'pose 第 1 张')).click();
    (await enabled('满意，下一步')).click();
    await frame.wait('[data-reskin-step="sheets"]', 30_000);
    assert((await run()).pose === 2, `the chosen pose image is used: ${(await run()).pose}`);
  });
  await check('changesToTheDesignSheetReachThePose', async () => {
    const deps = recording(robeDeps()), notes = [], prepare = deps.prepare;
    deps.prepare = async (input) => { if (input.outputKind === 'reskin-pose') notes.push(input.userPrompt); return prepare(input); };
    let record = await designRun(real205, deps);
    record = await runner.redrawDesign(record.runId, '去掉胡子', gptChoice, () => {}, deps);
    record = await runner.acceptDesign(record.runId);
    record = await runner.drawPose(record.runId, '脸再圆一点', gptChoice, () => {}, deps);
    // The change is said again, as the design sheet's note is not seen by the pose request.
    expectRoles(deps, 'reskin-pose', ['reskin-assembly-guide,reskin-design-sheet']);
    assert(notes[0].includes('去掉胡子') && notes[0].includes('修改要求：脸再圆一点'), notes[0]);
    // With the first design sheet, drawn without a change, nothing of it is said.
    record = await runner.backToDesign(record.runId);
    record = await runner.acceptDesign(record.runId, 0);
    await runner.drawPose(record.runId, '', gptChoice, () => {}, deps);
    expectRoles(deps, 'reskin-pose', ['reskin-assembly-guide,reskin-design-sheet', 'reskin-assembly-guide,reskin-design-sheet']);
    assert(!notes[1].includes('去掉胡子'), notes[1]);
  });
  await check('unsentSheetsFromBeforeAreLaidOutAgain', async () => {
    const deps = robeDeps(), record = await widenedAtSheets(deps), sent = deps.calls.start;
    const { planSheets } = await import('/src/modules/reskin/core/sheet.ts');
    const first = record.requests.findIndex((r) => r.kind === 'sheet'), [plan] = planSheets(template('205张让').runtimeSets[0].parts.filter((part) => record.requests[first].plan.slots.some((slot) => slot.regionName === part.regionName)).map((part) => ({ regionName: part.regionName, width: part.region.originalWidth, height: part.region.originalHeight })), '#21d921');
    const old = { ...record.requests[first], plan }; delete old.heads;
    await storage.saveRun({ ...record, widen: { ...record.widen, heads: undefined }, requests: [...record.requests.slice(0, first), old, ...record.requests.slice(first + 1)] });
    await storage.putBlob(storage.blobKey.sheet(record.runId, first), pngBlob(plan.width, plan.height, () => [33, 217, 33, 255]));
    const view = await runner.loadReskinRunView(record.runId);
    assert(view.record.checkpoint === 'sheets' && view.record.requests.filter((r) => r.kind === 'sheet').every((r) => r.heads) && JSON.stringify(view.record.widen.heads) === '["tou"]', `${view.record.checkpoint} ${JSON.stringify(view.record.widen.heads)}`);
    assert(view.record.requests.filter((r) => r.kind === 'design' || r.kind === 'pose').length === 2 && deps.calls.start === sent, 'the paid pictures stay, nothing is sent');
    assert(slotShape(view.record, 'tou')[0] > 1.4 * regionSize('205张让', 'tou')[0] && view.sheets[0].original.size > 20_000, 'the sheet shown is the new one');
  });
  await check('poseIsDrawnAfterTheTemplateItself', async () => {
    // UI comparison keeps the weaponless full-colour template (`guideNoWeapon`), while the AI pose request sends
    // the faceless 3D Loomis dummy-head pose guide (`pose-ai-guide`) so the template's face never leaks into the skin.
    const deps = recording(robeDeps()), record = await widenedAtSheets(deps), [, roles, hashes] = deps.sent.find(([kind]) => kind === 'reskin-pose');
    const { workflowBlobHash } = await import('/src/modules/workflow-generation/index.ts');
    const template205 = await storage.getBlob(storage.blobKey.guideNoWeapon(record.runId));
    const aiPoseGuide = await storage.getBlob(`${record.runId}:pose-ai-guide`);
    const design = await storage.getBlob(storage.blobKey.result(record.runId, record.design));
    assert(aiPoseGuide && template205, 'both UI poseTemplate and faceless pose-ai-guide are stored');
    const aiHash = await workflowBlobHash(aiPoseGuide), tplHash = await workflowBlobHash(template205);
    assert(aiHash !== tplHash, 'faceless AI pose guide replaces the template head/face');
    assert(roles.join() === 'reskin-assembly-guide,reskin-design-sheet' && hashes[0] === aiHash && hashes[1] === await workflowBlobHash(design), roles.join());
    const [tplImg, aiImg] = await Promise.all([imageOf(template205), imageOf(aiPoseGuide)]);
    let tplColour = 0, aiBodySolid = 0, aiBodyHueBleed = 0, upperDiff = 0;
    for (let i = 0; i < tplImg.rgba.length; i += 4) {
      if (tplImg.rgba[i + 3] > 200 && tplImg.rgba[i] - tplImg.rgba[i + 2] > 30) tplColour += 1;
      if (aiImg.rgba[i + 3] > 200) {
        aiBodySolid += 1;
        if (Math.abs(aiImg.rgba[i] - aiImg.rgba[i + 2]) > 30) aiBodyHueBleed += 1;
      }
      const pxIdx = i >> 2, y = Math.floor(pxIdx / tplImg.width);
      if (y < tplImg.height * 0.48 && (Math.abs(tplImg.rgba[i] - aiImg.rgba[i]) + Math.abs(tplImg.rgba[i + 1] - aiImg.rgba[i + 1]) + Math.abs(tplImg.rgba[i + 2] - aiImg.rgba[i + 2]) + Math.abs(tplImg.rgba[i + 3] - aiImg.rgba[i + 3])) > 32) {
        upperDiff += 1;
      }
    }
    assert(tplColour > 5000 && aiBodySolid > 15000 && aiBodyHueBleed === 0 && upperDiff > 2000, `UI colour=${tplColour}, AI plaster solid=${aiBodySolid}, hueBleed=${aiBodyHueBleed}, head replaced=${upperDiff}`);
  });
  await check('headTakesTheNewOutline', async () => {
    const deps = robeDeps();
    let record = await widenedAtSheets(deps);
    assert(JSON.stringify(record.widen.heads) === '["tou"]' && record.requests.filter((r) => r.kind === 'sheet').every((r) => r.heads === true), JSON.stringify(record.widen.heads));
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    assert(record.checkpoint === 'generated' && !record.suspectRegions.includes('tou'), `${record.checkpoint} ${record.suspectRegions}`);
    const [w, h] = regionSize('205张让', 'tou'), index = record.picks.tou, version = await imageOf(await storage.getBlob(storage.blobKey.version(record.runId, index, 'tou')));
    assert(version.width > w * 1.4 && version.height > h * 1.4, `the head has room around it: ${version.width}×${version.height}`);
    const view = await runner.loadReskinRunView(record.runId);
    await plays('205张让', view.runtime);
    // The template's head is still there to go back to, in its own box and place on the page.
    await runner.chooseReskinPartVersion(record.runId, 'tou', -1);
    const thumb = await imageOf((await runner.loadReskinRunView(record.runId)).parts.find((part) => part.regionName === 'tou').thumb);
    assert(thumb.width === w && thumb.height === h, `原版 ${thumb.width}×${thumb.height}`);
    await plays('205张让', (await runner.loadReskinRunView(record.runId)).runtime);
    await runner.chooseReskinPartVersion(record.runId, 'tou', index);
    const back = await runner.loadReskinRunView(record.runId);
    assert(same([...back.runtime.skeleton], [...view.runtime.skeleton]) && back.runtime.atlasText === view.runtime.atlasText, 'and back again');
    // Redrawing only the head shows the pose image's head again, not the template's.
    const outcome = await runner.repaintReskinParts(record.runId, { regions: ['tou'], note: '', choice: gptChoice }, () => {}, robeDeps());
    const last = outcome.record.requests.length - 1;
    assert(outcome.errorCode === null && outcome.record.requests[last].heads === true && outcome.record.picks.tou === last, `${outcome.errorCode}`);
  });
  /** The latest real run's head: the sheet's result with the head drawn at `scale` and `up` px higher in its slot. */
  const floatingHead = (deps, scale, up) => {
    const receive = deps.receive;
    return { ...deps, receive: async (receipt, store) => receive(receipt, async (output) => {
      const image = await imageOf(output.blob).catch(() => null), slot = deps.headSlot?.();
      if (!image || !slot || image.width !== slot.plan.width || output.outputIndex !== 0) return store(output);
      const { readRect, writeRect } = await import('/src/modules/reskin/core/image.ts'), { resizeRgba } = await import('/src/modules/reskin/core/resample.ts');
      const head = resizeRgba(readRect(image, slot.x, slot.y, slot.width, slot.height), Math.round(slot.width * scale), Math.round(slot.height * scale));
      for (let y = 0; y < slot.height; y += 1) for (let x = 0; x < slot.width; x += 1) image.rgba.set(image.rgba.subarray(0, 4), ((slot.y + y) * image.width + slot.x + x) * 4);
      writeRect(image, head, slot.x + Math.round((slot.width - head.width) / 2), slot.y + Math.max(0, Math.round((slot.height - head.height) / 2 - up)));
      return store({ ...output, blob: new Blob([encodeBrowserRgbaPng(image)], { type: 'image/png' }) });
    }) };
  };
  /** Where the head's picture lies in the template picture's pixels, read from the skeleton that comes out. */
  const headBox = async (runId) => {
    const { readSkel, refString } = await import('/src/modules/reskin/skel/codec.ts'), view = await runner.loadReskinRunView(runId);
    const { loadTemplateSpineFiles } = await import('/src/modules/reskin/templateFiles.ts'), before = readSkel((await loadTemplateSpineFiles(template('205张让'))).skeletonBytes), after = readSkel(view.runtime.skeleton);
    const find = (doc) => { for (const skin of doc.skins) for (const group of skin.slots) for (const entry of group.entries) if (refString(doc, entry.key) === 'tou' || refString(doc, entry.attachment.name) === 'tou') return entry.attachment; throw new Error('no head'); };
    return { before: find(before), after: find(after), view };
  };
  await check('floatingHeadIsPutOnTheNeck', async () => {
    const plain = robeDeps();
    let sheets = null;
    plain.headSlot = () => sheets;
    const deps = floatingHead(plain, 0.75, 20);
    let record = await widenedAtSheets(deps);
    const index = record.requests.findIndex((r) => r.kind === 'sheet' && r.plan.slots.some((slot) => slot.regionName === 'tou')), plan = record.requests[index].plan;
    sheets = { ...plan.slots.find((slot) => slot.regionName === 'tou'), plan };
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    assert(record.checkpoint === 'generated' && record.picks.tou === index && record.outputRules === 1, `${record.checkpoint} ${record.errorCode} ${record.outputRules}`);
    const version = await imageOf(await storage.getBlob(storage.blobKey.version(record.runId, index, 'tou'))), fitted = await headBox(record.runId);
    assert(fitted.view.parts.find((part) => part.regionName === 'tou').adjustable, 'the sliders apply to it');
    await plays('205张让', fitted.view.runtime);
    // Enlarged to about the template's size: the box in the skeleton is larger than the version that was cut out.
    const grown = fitted.after.width / version.width;
    assert(grown > 1.15 && grown <= 1.45, `${version.width} wide became ${fitted.after.width.toFixed(1)}`);
    // The sliders: bigger about the chin, then higher; both are kept and undone by going back to the middle.
    record = await runner.setReskinHead(record.runId, { size: 123 });
    const bigger = await headBox(record.runId);
    assert(record.headSize === 125 && Math.abs(bigger.after.width / fitted.after.width - 1.25) < 0.02, `${record.headSize}: ${bigger.after.width / fitted.after.width}`);
    record = await runner.setReskinHead(record.runId, { size: 100, rise: 10 });
    const higher = await headBox(record.runId), moved = Math.hypot(higher.after.x - fitted.after.x, higher.after.y - fitted.after.y);
    assert(record.headRise === 10 && Math.abs(higher.after.width - fitted.after.width) < 0.01 && Math.abs(moved - 0.1 * regionSize('205张让', 'tou')[1]) < 1.5, `moved ${moved}`);
    record = await runner.setReskinHead(record.runId, { size: 100, rise: 0, shift: 10 });
    const shifted = await headBox(record.runId), movedX = Math.hypot(shifted.after.x - fitted.after.x, shifted.after.y - fitted.after.y);
    assert(record.headShift === 10 && Math.abs(shifted.after.width - fitted.after.width) < 0.01 && Math.abs(movedX - 0.1 * regionSize('205张让', 'tou')[0]) < 1.5, `movedX ${movedX}`);
    record = await runner.setReskinHead(record.runId, { size: 999, rise: -99, shift: -99, turn: 99 });
    assert(record.headSize === 160 && record.headRise === -30 && record.headShift === -30 && record.headTurn === 45, `${record.headSize} ${record.headRise} ${record.headShift} ${record.headTurn}`);
    record = await runner.setReskinHead(record.runId, { size: 100, rise: 0, shift: 0, turn: -15 });
    const turned = await headBox(record.runId);
    assert(record.headTurn === -15 && !same([...turned.view.runtime.skeleton], [...fitted.view.runtime.skeleton]), 'head rotation updates output');
    record = await runner.setReskinHead(record.runId, { size: 100, rise: 0, shift: 0, turn: 0 });
    const back = await headBox(record.runId);
    assert(same([...back.view.runtime.skeleton], [...fitted.view.runtime.skeleton]), 'back to the automatic fit');
    // A run finished by the version before: its output still has the floating head. Opening it puts that right, without a request.
    const sent = deps.calls.start, old = new Blob([fitted.view.runtime.skeleton.slice(0, 10)]);
    for (const status of [{ status: 'waiting', checkpoint: 'preview' }, { status: 'done', checkpoint: null }]) {
      await storage.putBlob(storage.blobKey.skeleton(record.runId), old);
      await storage.saveRun({ ...record, ...status, outputRules: undefined });
      const views = await Promise.all([runner.loadReskinRunView(record.runId), runner.loadReskinRunView(record.runId)]);
      for (const view of views) assert(view.record.status === status.status && view.record.outputRules === 1 && same([...view.runtime.skeleton], [...fitted.view.runtime.skeleton]), `${status.status}: built again`);
    }
    assert(deps.calls.start === sent, 'nothing is sent');
    // 原版: the template's head has no sliders.
    await storage.saveRun({ ...(await storage.getRun(record.runId)), status: 'waiting', checkpoint: 'preview' });
    await runner.chooseReskinPartVersion(record.runId, 'tou', -1);
    assert(!(await runner.loadReskinRunView(record.runId)).parts.some((part) => part.adjustable), 'no sliders for the template head');
  });
  await check('pageHeadSliders', async () => {
    await startComposer('205张让');
    const before = await runIds();
    (await frame.waitButton('开始换皮')).click();
    (await enabled('开始生成')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    const slider = (name) => until(() => { const element = frame.$(`[data-reskin-slider="${name}"]`); return element && !element.disabled ? element : null; }, 30_000, `${name} enabled`);
    const run = async () => (await storage.listRuns()).find((entry) => !before.has(entry.runId));
    await slider('头部大小');
    await frame.waitText('头部大小：100%'); await frame.waitText('头部高低：不动'); await frame.waitText('头部左右：不动'); await frame.waitText('头部旋转：不转');
    // All four moved in one go: saved cleanly.
    frame.setValue(await slider('头部大小'), '120'); frame.setValue(frame.$('[data-reskin-slider="头部高低"]'), '-5'); frame.setValue(frame.$('[data-reskin-slider="头部左右"]'), '8'); frame.setValue(frame.$('[data-reskin-slider="头部旋转"]'), '12');
    await frame.waitText('头部大小：120%', 3000); await frame.waitText('头部高低：往下 5%', 3000); await frame.waitText('头部左右：往右 8%', 3000); await frame.waitText('头部旋转：顺时针 12°', 3000);
    await until(async () => { const now = await run(); return now.headSize === 120 && now.headRise === -5 && now.headShift === 8 && now.headTurn === 12; }, 30_000, 'all four saved');
    await slider('头部旋转');
    assert(frame.doc.body.innerText.includes('头部大小：120%') && frame.doc.body.innerText.includes('头部高低：往下 5%') && frame.doc.body.innerText.includes('头部左右：往右 8%') && frame.doc.body.innerText.includes('头部旋转：顺时针 12°'), 'all four stay');
  });
  /** 张让 himself on a plain background, his head cut off and laid on again the wrong way round and a quarter too small: what the model drew on the latest real run. */
  const wrongHead = async (runId, { turned = true, scale = 0.75 } = {}) => {
    const { cutHeadOff, layHead, mirrorHead, withoutHead } = await import('/src/modules/reskin/core/poseHead.ts'), BACK = [255, 0, 170];
    await runner.loadReskinRunView(runId);
    const guide = await imageOf(await storage.getBlob(storage.blobKey.guideNoWeapon(runId))), { width, height } = guide, bits = new Uint8Array(width * height), picture = { width, height, rgba: new Uint8Array(width * height * 4) };
    for (let at = 0; at < bits.length; at += 1) { const a = guide.rgba[at * 4 + 3] / 255; bits[at] = a > 0.5 ? 1 : 0; picture.rgba.set([...BACK.map((value, k) => Math.round(guide.rgba[at * 4 + k] * a + value * (1 - a))), 255], at * 4); }
    const drawn = { width, height, bits }, cut = cutHeadOff(picture, drawn, { left: 0, right: 620, top: 0, bottom: 520, skull: 80 }), wrong = withoutHead(picture, drawn, cut, BACK);
    layHead(wrong, turned ? mirrorHead(cut) : cut, { scale, dx: (1 - scale) * cut.chin[0], dy: (1 - scale) * cut.chin[1] - (scale < 1 ? 30 : 0) });
    return { blob: new Blob([encodeBrowserRgbaPng(wrong)], { type: 'image/png' }), cut };
  };
  const faceSide = async (blob) => { const { cutHeadOff } = await import('/src/modules/reskin/core/poseHead.ts'), picture = await imageOf(blob), { width, height, rgba } = picture, bits = new Uint8Array(width * height); for (let at = 0; at < bits.length; at += 1) bits[at] = Math.max(Math.abs(rgba[at * 4] - 255), rgba[at * 4 + 1], Math.abs(rgba[at * 4 + 2] - 170)) > 48 ? 1 : 0; const cut = cutHeadOff(picture, { width, height, bits }, { left: 0, right: 620, top: 0, bottom: 520, skull: 80 }); return cut && { faces: cut.faces, width: cut.image.width }; };
  await check('poseImageWithTheWrongHeadIsPutRight', async () => {
    // Default (POSE_RULES = 4) never auto-slices or auto-mirrors the model's raw pose image; manual flip stays available.
    const deps = recording(robeDeps());
    let record = await designRun(real205, deps);
    record = await runner.acceptDesign(record.runId);
    record = await runner.drawPose(record.runId, '', gptChoice, () => {}, deps);
    const index = record.requests.length - 1, sent = deps.calls.start, { blob } = await wrongHead(record.runId);
    await storage.putBlob(storage.blobKey.result(record.runId, index), blob);
    record = await storage.getRun(record.runId); delete record.requests[index].head; delete record.requests[index].headRules; await storage.saveRun(record);
    const [view, other] = await Promise.all([runner.loadReskinRunView(record.runId), runner.loadReskinRunView(record.runId)]);
    const [shown] = view.poses, was = await faceSide(blob), now = await faceSide(shown.image);
    assert(!shown.head.turned && !shown.head.enlarged && !shown.head.changed && !shown.head.turn && !other.poses[0].head.changed, JSON.stringify(shown.head));
    assert(was.faces === 'left' && now.faces === 'left' && shown.image.size === blob.size, 'raw pose image kept untouched by default');
    assert((await storage.getBlob(storage.blobKey.result(record.runId, index))).size === blob.size, 'the paid picture is kept as it came');
    // Old auto-flipped pose record upgraded under POSE_RULES = 4 restores the clean raw image.
    record = await storage.getRun(record.runId); record.requests[index].headRules = 3; record.requests[index].head = { changed: true, turned: true, enlarged: false, turn: false };
    await storage.saveRun(record); await storage.putBlob(storage.blobKey.poseHead(record.runId, index), blob);
    const again = (await runner.loadReskinRunView(record.runId)).poses[0];
    assert(!again.head.turn && !again.head.turned && !again.head.changed && (await storage.getRun(record.runId)).requests[index].headRules === 4, JSON.stringify(again.head));
    // Manual 头左右翻转 mirrors in place (left → right) and toggles back cleanly to raw (right → left).
    await runner.turnPoseHead(record.runId, index, true);
    const flipped = (await runner.loadReskinRunView(record.runId)).poses[0];
    assert(flipped.head.turn && flipped.head.changed && (await faceSide(flipped.image)).faces === 'right', 'turned by hand');
    const fixed = await storage.getBlob(storage.blobKey.poseHead(record.runId, index));
    // The parts sheet and the paid request use the picture chosen by the user.
    record = await runner.acceptPose(record.runId, index);
    assert(deps.calls.start === sent, 'accepting sends nothing');
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    const { workflowBlobHash } = await import('/src/modules/workflow-generation/index.ts'), [, roles, hashes] = deps.sent.find(([kind]) => kind === 'reskin-sheet');
    assert(hashes[roles.indexOf('reskin-pose-image')] === await workflowBlobHash(fixed), 'the manually flipped picture is sent');
    const after = await runner.loadReskinRunView(record.runId);
    assert((await faceSide(after.poseImage)).faces === 'right', 'and shown when looking back');
  });
  await check('poseImageWithTheRightHeadStaysAsDrawn', async () => {
    let record = await designRun(real205, robeDeps());
    record = await runner.acceptDesign(record.runId);
    record = await runner.drawPose(record.runId, '', gptChoice, () => {}, robeDeps());
    const index = record.requests.length - 1, { blob } = await wrongHead(record.runId, { turned: false, scale: 1 });
    await storage.putBlob(storage.blobKey.result(record.runId, index), blob);
    record = await storage.getRun(record.runId); delete record.requests[index].head; delete record.requests[index].headRules; await storage.saveRun(record);
    const [shown] = (await runner.loadReskinRunView(record.runId)).poses;
    assert(shown.head && !shown.head.changed && !shown.head.turned && shown.image.size === blob.size, JSON.stringify(shown.head));
  });
  await check('pageTurnsTheHead', async () => {
    await startComposer('205张让');
    (await until(() => frame.$('[data-reskin-design-toggle]'), 5000, 'design checkbox')).click();
    const before = await runIds(), run = async () => (await storage.listRuns()).find((entry) => !before.has(entry.runId));
    (await enabled('生成三视图')).click();
    await frame.wait('[data-reskin-step="design"] img[alt="三视图"]', 60_000);
    (await enabled('满意，下一步')).click();
    await frame.wait('[data-reskin-step="pose"] img[alt="模板姿势"]', 60_000);
    (await enabled('生成同姿势图')).click();
    await frame.wait('[data-reskin-step="pose"] img[alt="同姿势图"]', 60_000);
    const record = await until(async () => { const now = await run(); return now?.status === 'waiting' ? now : null; }, 30_000, 'the pose image'), index = record.requests.findIndex((r) => r.kind === 'pose');
    await storage.putBlob(storage.blobKey.result(record.runId, index), (await wrongHead(record.runId)).blob);
    const fresh = await storage.getRun(record.runId); delete fresh.requests[index].head; delete fresh.requests[index].headRules; await storage.saveRun(fresh);
    await frame.goto('/?reskinFake=1');
    (await until(() => frame.$$('[data-reskin-recent] button').find((button) => button.textContent.includes('等你确认')), 30_000, 'the run in the list')).click();
    const button = () => until(() => { const element = frame.$('[data-reskin-turn-head]'); return element && !element.disabled ? element : null; }, 60_000, '头左右翻转');
    await button();
    await frame.waitText('当前显示模型原图（未自动改动头部）。');
    const picture = () => frame.$('[data-reskin-step="pose"] img[alt="同姿势图"]').src, first = picture();
    (await button()).click();
    await until(async () => (await run()).requests[index].head.turn === true, 30_000, 'turned');
    await until(() => picture() !== first, 10_000, 'another picture');
    assert((await button()).getAttribute('aria-pressed') === 'true', 'shown as pressed');
    await frame.waitText('已按你的要求翻转头部');
    assert(!frame.doc.body.innerText.includes('没能安全识别出完整的脸'), 'a face was found');
  });
  await check('pageSliderGivesUpAfterAFailedSave', async () => {
    await startComposer('205张让');
    const before = await runIds();
    (await frame.waitButton('开始换皮')).click();
    (await enabled('开始生成')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    const usable = () => until(() => { const element = frame.$('[data-reskin-slider="头部大小"]'); return element && !element.disabled ? element : null; }, 30_000, 'slider enabled');
    await usable();
    // Another tab finished this run meanwhile: the size cannot be saved.
    const run = (await storage.listRuns()).find((entry) => !before.has(entry.runId));
    await storage.saveRun({ ...run, status: 'done', checkpoint: null });
    frame.setValue(await usable(), '130');
    await frame.waitText('头部大小：130%', 3000);
    await frame.waitText('头部大小：100%', 10_000);
    let flips = 0;
    const watch = new MutationObserver((list) => { flips += list.length; });
    watch.observe(frame.$('[data-reskin-slider="头部大小"]'), { attributes: true, attributeFilter: ['disabled'] });
    await sleep(2500); watch.disconnect();
    assert(flips === 0 && frame.doc.querySelector('[role="alert"]'), `tried again ${flips} times; message ${Boolean(frame.doc.querySelector('[role="alert"]'))}`);
  });
  await check('refreshLeavesAChangedRunAlone', async () => {
    // Another tab sends a redraw while this one is making an old output anew.
    const deps = robeDeps(); let record = await widenedAtSheets(deps);
    record = await runner.generateReskinRun(record.runId, gptChoice, () => {}, deps);
    const old = { ...record, outputRules: undefined };
    await storage.saveRun(old);
    const opening = runner.loadReskinRunView(record.runId);
    await until(async () => true, 100, 'a moment');
    const changed = { ...old, requests: [...old.requests, { ...old.requests.at(-1), kind: 'repaint', group: 1, status: 'sent', operationId: 'op-paid' }], status: 'generating' };
    await storage.saveRun(changed);
    await opening;
    const after = await storage.getRun(record.runId);
    assert(after.requests.at(-1).operationId === 'op-paid' && after.status === 'generating', 'the paid request is still known');
    await storage.saveRun(record);
  });
  await check('runsFromBeforeKeepTheirHeadBox', async () => {
    // A run made before heads had room: its sheets carry no flag and its slots have the template's size.
    let record = await startRun({ template: template('217双刀兵'), reference, userPrompt: '', choice: null, fake: true }, () => {});
    const { planSheets, renderSheet } = await import('/src/modules/reskin/core/sheet.ts');
    const { loadTemplateForReskin } = await import('/src/modules/reskin/templateFiles.ts');
    const { classifyParts } = await import('/src/modules/reskin/core/classify.ts');
    const { fakeRepaintSheet } = await import('/src/modules/reskin/core/fakeRepaint.ts');
    const t = template('217双刀兵'), loaded = await loadTemplateForReskin(t), sizes = classifyParts(t).filter((part) => ['character', 'weapon'].includes(part.lane)).map((part) => ({ regionName: part.regionName, width: part.region.originalWidth, height: part.region.originalHeight, weapon: part.lane === 'weapon' }));
    const [plan] = planSheets(sizes, record.requests[0].plan.backgroundColor), sheet = renderSheet(plan, loaded.originals), png = (image) => new Blob([encodeBrowserRgbaPng(image)], { type: 'image/png' });
    await storage.putBlob(storage.blobKey.sheet(record.runId, 0), png(sheet));
    await storage.putBlob(storage.blobKey.result(record.runId, 0), png(fakeRepaintSheet(sheet, plan.backgroundColor)));
    const old = { ...record.requests[0], plan, status: 'sent', operationId: 'op-old' }; delete old.heads;
    await storage.saveRun({ ...record, status: 'generating', checkpoint: 'generated', picks: {}, requests: [old, ...record.requests.slice(1)] });
    await frame.goto('/');
    const fresh = await frame.import('/src/modules/reskin/runner.ts');
    await until(async () => (await storage.getRun(record.runId)).status === 'waiting', 30_000, 'the old run to be finished');
    record = await storage.getRun(record.runId);
    const version = await imageOf(await storage.getBlob(storage.blobKey.version(record.runId, 0, 'head')));
    assert(JSON.stringify([version.width, version.height]) === JSON.stringify(regionSize('217双刀兵', 'head')) && !record.suspectRegions.length, `${version.width}×${version.height} ${record.suspectRegions}`);
    const view = await runner.loadReskinRunView(record.runId);
    await plays('217双刀兵', view.runtime);
    // A redraw of its head is made the new way and still fits into the old sheet's picture.
    const outcome = await fresh.repaintReskinParts(record.runId, { regions: ['head'], note: '', choice: null }, () => {});
    assert(outcome.errorCode === null && outcome.record.requests.at(-1).heads === true, `${outcome.errorCode}`);
    const after = await runner.loadReskinRunView(record.runId);
    await plays('217双刀兵', after.runtime);
    const shown = await imageOf(after.sheets[0].current);
    assert(shown.width === plan.width && shown.height === plan.height, 'the current result is laid out like the old sheet');
  });
  await check('repeatKeepsTheDesignSheets', async () => {
    const deps = recording(robeDeps());
    let record = await designRun({ ...real506, weaponReference: weaponPicture }, deps);
    record = await runner.redrawDesign(record.runId, '袖子更宽', gptChoice, () => {}, deps);
    const sent = deps.calls.start, again = await runner.repeatFromDesign(record.runId);
    assert(again.runId !== record.runId && again.status === 'waiting' && again.checkpoint === 'design' && again.hasWeaponReference && deps.calls.start === sent, `${again.status}/${again.checkpoint}, sent ${deps.calls.start - sent}`);
    const view = await runner.loadReskinRunView(again.runId);
    assert(view.designs.length === 2 && again.requests[1].note === '袖子更宽', `${view.designs.length} design sheets`);
    let next = await runner.acceptDesign(again.runId, 0);
    next = await runner.drawPose(next.runId, '', gptChoice, () => {}, deps);
    assert(deps.calls.start === sent + 1 && next.requests.at(-1).design === 0, 'only the pose image is paid for');
    // The template was updated since: the design sheets show the character alone, so they still serve.
    await storage.saveRun({ ...(await storage.getRun(record.runId)), templateVersion: 'sha256-old' });
    const onNew = await runner.repeatFromDesign(record.runId);
    assert(onNew.templateVersion === template('506魔神张角').version && (await runner.acceptDesign(onNew.runId)).checkpoint === 'pose', onNew.templateVersion);
    await runner.deleteReskinRun(record.runId);
    assert((await runner.loadReskinRunView(again.runId)).designSheet, 'it does not need the first run any more');
  });
  await check('pageRepeatStartsAtTheDesign', async () => {
    await startComposer('205张让');
    (await until(() => frame.$('[data-reskin-design-toggle]'), 5000, 'design checkbox')).click();
    await passDesignAndPose();
    await frame.waitText('头部已经换成同姿势图里的样子');
    (await enabled('开始生成')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    (await enabled('满意，下一步')).click();
    await frame.wait('[data-reskin-step="preview"]', 60_000);
    (await enabled('满意，完成')).click();
    await frame.wait('[data-reskin-step="done"]', 60_000);
    (await enabled('再来一次')).click();
    await frame.wait('[data-reskin-step="design"] img[alt="三视图"]', 30_000);
    await frame.waitText('三视图沿用上次的，不用重新生成');
  });
  await check('pageWidenToggle', async () => {
    await startComposer('205张让');
    (await until(() => frame.$('[data-reskin-design-toggle]'), 5000, 'design checkbox')).click();
    const before = await runIds();
    await passDesignAndPose();
    const toggle = () => until(() => { const box = frame.$('[data-reskin-widen-toggle]'); return box && !box.disabled ? box : null; }, 30_000, 'widen toggle');
    assert((await toggle()).checked, 'on by default');
    await frame.waitText(/衣服跟着变宽/u);
    await frame.waitText(/照同姿势图加宽了 \d+ 个部件/u);
    const run = async () => (await storage.listRuns()).find((entry) => !before.has(entry.runId));
    const sheetImage = () => frame.$('[data-reskin-step="sheets"] img')?.src;
    const wide = await until(sheetImage, 10_000, 'the parts sheet'), names = Object.keys((await run()).widen.parts);
    assert(names.length >= 3, `${names}`);
    (await toggle()).click();
    await until(async () => (await run()).widen.enabled === false, 10_000, 'off');
    await until(() => sheetImage() && sheetImage() !== wide, 10_000, 'the sheet changes');
    assert(!(await toggle()).checked, 'shown as off');
    await frame.waitText('已关掉，衣服沿用模板的轮廓');
    await frame.waitText('将发送 1 次生图请求，约 1 分钟');
    (await toggle()).click();
    await until(async () => (await run()).widen.enabled === true, 10_000, 'on again');
    (await enabled('开始生成')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    assert(!frame.$('[data-reskin-widen-toggle]'), 'no longer offered once generated');
  });
  await check('deleteWhileGeneratingStopsAndDoesNotResurrect', async () => {
    const deps = fakeDeps((receipt) => (receipt.cancelledByUser ? { status: 'cancelled' } : { status: 'generating' }));
    let runId = '';
    const running = startRun({ template: template('505魔神马超'), reference, userPrompt: '', choice: gptChoice, fake: false, onRunId: (id) => { runId = id; } }, () => {}, deps);
    await waitFor(() => runId && deps.calls.start === 1);
    await runner.deleteReskinRun(runId, deps);
    await running;
    await sleep(60);
    assert(!(await storage.getRun(runId)), 'deleted run stays deleted after generator exits');
    assert((await storage.listBlobKeys(runId)).length === 0, 'no orphan blobs left behind');
    assert(deps.calls.start === 1 && deps.calls.cancel >= 1, `start ${deps.calls.start} cancel ${deps.calls.cancel}`);
  });
  await check('pageRecentDeleteAndClickResponse', async () => {
    const waitingRun = await runner.prepareReskinRun({ template: template('205张让'), reference, userPrompt: '', choice: null, fake: true });
    const now = Date.now();
    const failedRunId = '1'.repeat(32);
    const pendingRunId = '2'.repeat(32);
    await storage.saveRun({
      runId: failedRunId, createdAt: new Date(now + 1000).toISOString(), templateId: '205张让', templateVersion: template('205张让').version,
      userPrompt: '', status: 'failed', checkpoint: null, requests: [], picks: {}, lastRepaint: null, sheetCount: 0,
      warnings: [], suspectRegions: [], errorCode: 'RESKIN_FAILED', fake: true, remoteModelId: null,
    });
    await storage.putBlob(storage.blobKey.reference(pendingRunId), reference);
    await storage.saveRun({
      runId: pendingRunId, createdAt: new Date(now + 2000).toISOString(), templateId: '205张让', templateVersion: template('205张让').version,
      userPrompt: '', status: 'generating', checkpoint: 'generated', operationIds: ['slow-op-1'], finalPrompts: [], requests: [], picks: {}, lastRepaint: null, sheetCount: 1, receivedSheets: 0,
      warnings: [], suspectRegions: [], errorCode: null, fake: false, remoteModelId: 'gpt-image-2',
    });
    await frame.goto('/?reskinFake=1');
    await frame.wait(`[data-reskin-recent-open="${waitingRun.runId}"]`, 30_000);
    // Every recent row has an enabled delete button right beside the open button.
    for (const id of [waitingRun.runId, failedRunId, pendingRunId]) {
      const openBtn = frame.$(`[data-reskin-recent-open="${id}"]`);
      const delBtn = frame.$(`[data-reskin-recent-delete="${id}"]`);
      assert(openBtn && !openBtn.disabled, `open enabled for ${id}`);
      assert(delBtn && !delBtn.disabled, `delete enabled for ${id}`);
    }
    // Clicking a failed run shows its failure notice immediately.
    frame.$(`[data-reskin-recent-open="${failedRunId}"]`).click();
    await frame.waitText('这次换皮没有完成', 10_000);
    // Clicking the waiting run opens step ①.
    frame.$(`[data-reskin-recent-open="${waitingRun.runId}"]`).click();
    await frame.wait('[data-reskin-step="sheets"]', 30_000);
    // Deleting the currently open waiting run removes it and clears the view.
    frame.$(`[data-reskin-recent-delete="${waitingRun.runId}"]`).click();
    await frame.gone(`[data-reskin-recent-open="${waitingRun.runId}"]`, 10_000);
    await frame.gone('[data-reskin-step="sheets"]', 10_000);
    // Deleting the generating run removes it immediately without waiting for completion.
    frame.$(`[data-reskin-recent-delete="${pendingRunId}"]`).click();
    await frame.gone(`[data-reskin-recent-open="${pendingRunId}"]`, 10_000);
    // Deleting the failed run cleans it up too.
    frame.$(`[data-reskin-recent-delete="${failedRunId}"]`).click();
    await frame.gone(`[data-reskin-recent-open="${failedRunId}"]`, 10_000);
    assert(!(await storage.getRun(waitingRun.runId)) && !(await storage.getRun(pendingRunId)) && !(await storage.getRun(failedRunId)), 'all deleted from IndexedDB');
  });

  await runUploadChecks({ check, frame, runner, storage, template, reference, startRun, unzipSync, decode, encode: encodeBrowserRgbaPng, assert, until, plays, robeRunOf: () => robeRunId, enabled, startComposer, choice: gptChoice, providerCalls });
  await runPartWidenChecks({ check, frame, runner, storage, template, reference, startRun, unzipSync, decode, encode: encodeBrowserRgbaPng, assert, until, plays, robeRunOf: () => robeRunId, enabled, startComposer });
  await runDetailChecks({ check, frame, runner, storage, template, reference, referencePng, choice: gptChoice, providerCalls, startRun, unzipSync, decode, assert, until });
  await runTemplateChecks({ check, frame, runner, storage, template, templateFile, referencePng, unzipSync, assert, until, sleep });

  // Nothing but this server was contacted, from this page or the app frame.
  const external = [...performance.getEntriesByType('resource'), ...(frame.win?.performance.getEntriesByType('resource') ?? [])]
    .map((entry) => new URL(entry.name).origin).filter((origin) => origin !== location.origin);
  if (external.length) { failed.push('externalRequests'); print(`FAIL externalRequests: ${[...new Set(external)].join(', ')}`); }
  return { passed, failed };
}
