// 画质 and 成品清晰度: what is chosen goes with every request, a 2K result is cut from its own pixels, and the output with twice
// the template's pixels plays like the one with the template's. Run by reskinChecks.mjs.

export async function runDetailChecks({ check, frame, runner, storage, template, reference, referencePng, choice, providerCalls, startRun, unzipSync, decode, assert, until }) {
  const { parseAtlasText } = await import('/src/modules/reskin/core/atlasWrite.ts');
  const { loadTemplateRuntime } = await import('/src/modules/template-index/staticTemplateRepository.ts');
  const { captureSpineFrame } = await import('/src/modules/frame-capture/browserCapture.ts');
  const { idleAnimationOf } = await import('/src/modules/reskin/core/classify.ts');
  const PIXI = await import('pixi.js');
  const imageOf = async (blob) => decode(new Uint8Array(await blob.arrayBuffer()));
  const pageOf = async (runId) => imageOf(await storage.getBlob(storage.blobKey.page(runId)));
  const regionsOf = (atlasText) => new Map(parseAtlasText(atlasText).pages.flatMap((page) => page.regions.map((region) => [region.name, region])));
  const templateAtlas = async (id) => { const t = template(id), runtime = t.runtimeSets[0]; return (await fetch(t.files.find((file) => file.relativePath === runtime.atlasPath).url)).text(); };
  const templatePage = (id) => { const t = template(id); return t.files.find((file) => file.relativePath === t.runtimeSets[0].pages[0].relativePath); };
  let sharpRunId = '';

  await check('chosenDetailGoesWithEveryRequest', async () => {
    const before = (await providerCalls()).length, deps = { ...runner.defaultReskinDeps, pollMs: 50 }, wished = { ...choice, detail: { resolution: '2K', quality: 'high' } };
    const { encodeBrowserRgbaPng } = await import('/src/modules/image-processing/browserPngCodec.ts');
    const weaponRef = new Blob([encodeBrowserRgbaPng({ width: 120, height: 360, rgba: (() => { const a = new Uint8Array(120 * 360 * 4); for (let y = 0; y < 360; y += 1) for (let x = 40; x < 80; x += 1) a.set([90, 50, 30, 255], (y * 120 + x) * 4); return a; })() })], { type: 'image/png' });
    const record = await startRun({ template: template('217双刀兵'), reference, weaponReference: weaponRef, userPrompt: '', choice: wished, fake: false }, () => {}, deps);
    assert(record.status === 'waiting' && record.suspectRegions.length === 0, `${record.status} ${record.errorCode} suspect ${record.suspectRegions}`);
    const calls = (await providerCalls()).slice(before);
    assert(calls.length === 2 && calls.every((call) => call.parameters.resolution === '2K' && call.parameters.quality === 'high'), JSON.stringify(calls));
    sharpRunId = record.runId;
    for (const index of record.requests.keys()) { const result = await imageOf(await storage.getBlob(storage.blobKey.result(record.runId, index))), { plan } = record.requests[index]; assert(result.width === plan.width * 1.625, `the fake model draws 2K: ${result.width} for ${plan.width}`); }
    // The stored versions stay in the template's pixels, also from a larger picture.
    const sheet = record.requests.findIndex((request) => request.kind === 'sheet'), part = template('217双刀兵').runtimeSets[0].parts.find((entry) => entry.regionName === 'wuqi').region;
    const version = await imageOf(await storage.getBlob(storage.blobKey.version(record.runId, sheet, 'wuqi')));
    assert(version.width === part.originalWidth && version.height === part.originalHeight, `${version.width}×${version.height}`);
  });
  await check('detailTheModelLacksIsRefusedBeforeSending', async () => {
    const before = (await providerCalls()).length;
    const record = await startRun({ template: template('217双刀兵'), reference, userPrompt: '', choice: { ...choice, detail: { quality: 'max' } }, fake: false }, () => {}, { ...runner.defaultReskinDeps, pollMs: 50 });
    assert(record.status === 'failed' && record.errorCode === 'WORKFLOW_DETAIL_UNSUPPORTED', `${record.status} ${record.errorCode}`);
    assert((await providerCalls()).length === before, 'nothing was sent');
  });
  await check('newRunsComeOutSharp', async () => {
    assert(sharpRunId, 'needs chosenDetailGoesWithEveryRequest');
    const record = await storage.getRun(sharpRunId), small = templatePage('217双刀兵'), page = await pageOf(sharpRunId), atlasText = await (await storage.getBlob(storage.blobKey.atlas(sharpRunId))).text();
    assert(record.outputScale === 2, `outputScale ${record.outputScale}`);
    assert(page.width >= small.width * 2 && page.width % 2 === 0 && page.width <= 4096 && page.height <= 4096, `${page.width}×${page.height} for ${small.width}×${small.height}`);
    assert(new RegExp(`size:\\s*${page.width},\\s*${page.height}`, 'u').test(atlasText), `the atlas says so: ${atlasText.split('\n').slice(0, 4).join(' ')}`);
    const before = regionsOf(await templateAtlas('217双刀兵')), after = regionsOf(atlasText);
    let same = 0;
    for (const [name, region] of before) if (after.get(name).x === region.x * 2 && after.get(name).packedWidth === region.packedWidth * 2) same += 1;
    assert(after.size === before.size && same >= before.size - 3, `${same} of ${before.size} regions where they were`);
    const zip = unzipSync(new Uint8Array(await (await runner.exportReskinRunZip(sharpRunId)).arrayBuffer())), name = Object.keys(zip).find((key) => key.endsWith('.atlas.txt') || key.endsWith('.atlas'));
    assert(new TextDecoder().decode(zip[name]) === atlasText, 'the download has the same atlas');
    assert(JSON.parse(new TextDecoder().decode(zip['manifest.json'])).outputScale === 2, 'and says so');
    const arm = [...before].find(([region]) => zip[`parts/${region}.png`] && region !== 'wuqi' && region !== 'head')[0], part = template('217双刀兵').runtimeSets[0].parts.find((entry) => entry.regionName === arm).region, single = decode(zip[`parts/${arm}.png`]);
    assert(single.width === part.originalWidth * 2, `${arm}: ${single.width} for ${part.originalWidth}`);
  });
  await check('sharpOutputPlaysLikeTheOther', async () => {
    assert(sharpRunId, 'needs chosenDetailGoesWithEveryRequest');
    const t = template('217双刀兵');
    const picture = async () => {
      const view = await runner.loadReskinRunView(sharpRunId), loaded = await loadTemplateRuntime(t, t.runtimeSets[0].runtimeSetId, undefined, view.runtime);
      const renderer = new PIXI.Renderer({ width: 512, height: 512, backgroundAlpha: 0, preserveDrawingBuffer: true, antialias: true });
      try {
        const { color } = await captureSpineFrame(loaded, renderer, { schemaVersion: 'frame-capture-spec-1', templateId: t.templateId, animationName: idleAnimationOf(t), time: { kind: 'microseconds', value: 0 }, loop: false, skinName: null, canvas: { width: 512, height: 512, padding: 24 }, includeSlotIdMap: false, framing: 'full-skeleton', hiddenSlotIndices: [] });
        return decode(color.bytes);
      } finally { renderer.destroy(); loaded.dispose(); }
    };
    const sharp = await picture();
    const record = await runner.setReskinSharp(sharpRunId, false);
    assert(record.outputScale === 1 && record.status === 'waiting' && record.checkpoint === 'generated', `${record.outputScale} ${record.status}/${record.checkpoint}`);
    const small = templatePage('217双刀兵'), page = await pageOf(sharpRunId);
    assert(page.width < small.width * 2, `back to the template's size: ${page.width}`);
    const plain = await picture();
    let off = 0, shown = 0, outline = 0;
    for (let at = 0; at < plain.rgba.length; at += 4) {
      if (!plain.rgba[at + 3] && !sharp.rgba[at + 3]) continue;
      shown += 1; off += Math.abs(plain.rgba[at] - sharp.rgba[at]); if ((plain.rgba[at + 3] > 128) !== (sharp.rgba[at + 3] > 128)) outline += 1;
    }
    assert(shown > 5000 && outline < 0.03 * shown && off / shown < 22, `${shown} px shown, ${outline} differ in outline, colours ${(off / shown).toFixed(1)} apart`);
    // Also when it is finished, and nothing is sent for it.
    const calls = (await providerCalls()).length;
    await runner.setReskinCheckpoint(sharpRunId, 'preview'); await runner.setReskinCheckpoint(sharpRunId, 'done');
    const done = await runner.setReskinSharp(sharpRunId, true);
    assert(done.status === 'done' && done.outputScale === 2 && (await storage.getRun(sharpRunId)).outputScale === 2 && (await pageOf(sharpRunId)).width >= small.width * 2, 'a finished run can be made sharp');
    assert((await providerCalls()).length === calls, 'without a request');
  });
  await check('aRunWithoutItsResultsStillComesOut', async () => {
    const record = await startRun({ template: template('222短刀兵'), reference, userPrompt: '', choice: null, fake: true }, () => {});
    for (const index of record.requests.keys()) await storage.putBlob(storage.blobKey.result(record.runId, index), new Blob(['gone']));
    const fresh = await import(`/src/modules/reskin/runner.ts?fresh=${Date.now()}`);
    await fresh.setReskinSharp(record.runId, false);
    const again = await fresh.setReskinSharp(record.runId, true);
    assert(again.outputScale === 2, 'its stored parts are enlarged instead');
  });
  await check('largestTemplateComesOutSharp', async () => {
    // 2029×2009: its sharp page is just above 16 million pixels.
    const started = performance.now(), record = await startRun({ template: template('205张让'), reference, userPrompt: '', choice: null, fake: true }, () => {});
    const page = await storage.getBlob(storage.blobKey.page(record.runId)), bitmap = await createImageBitmap(page);
    assert(record.outputScale === 2 && bitmap.width === 4058 && bitmap.height >= 4018, `${record.outputScale}: ${bitmap.width}×${bitmap.height}`);
    const edit = performance.now();
    await runner.chooseReskinPartVersion(record.runId, 'tou', -1);
    const seconds = (performance.now() - edit) / 1000;
    assert(seconds < 12, `one change takes ${seconds.toFixed(1)} s (the run took ${((edit - started) / 1000).toFixed(1)} s)`);
  });

  const setModels = (which) => fetch(`/reskin-smoke/models?which=${which}`);
  const options = (selector) => [...frame.$$(`${selector} option`)].map((option) => option.value);
  const choose = (selector, value) => { const select = frame.$(selector); select.value = value; select.dispatchEvent(new frame.win.Event('change', { bubbles: true })); };
  await check('detailIsChosenOnThePage', async () => {
    localStorage.removeItem('spine-reskin-last-detail'); localStorage.removeItem('spine-reskin-last-model');
    await setModels('new');
    try {
      await frame.goto('/reskin');
      await frame.wait('[data-reskin-resolution]', 20_000);
      assert(frame.$('[data-reskin-resolution]').value === '2K' && frame.$('[data-reskin-quality]').value === 'auto', `at first ${frame.$('[data-reskin-resolution]').value}/${frame.$('[data-reskin-quality]').value}`);
      assert(JSON.stringify(options('[data-reskin-resolution]')) === '["1K","2K","4K"]' && JSON.stringify(options('[data-reskin-quality]')) === '["auto","low","medium","high","xhigh","max"]', `${options('[data-reskin-resolution]')} ${options('[data-reskin-quality]')}`);
      assert(/2K（2496×1664）/u.test(frame.$('[data-reskin-resolution]').textContent), 'says how many pixels that is');
      choose('[data-reskin-resolution]', '4K'); choose('[data-reskin-quality]', 'max');
      await until(() => frame.$('[data-reskin-resolution]').value === '4K' && frame.$('[data-reskin-quality]').value === 'max', 3000, 'both chosen');
      // A model without 精细度 and with less 画质 takes the nearest; the wish comes back with the other model.
      const model = [...frame.$$('select[aria-label="生图模型"] option')].find((option) => option.textContent.includes('wan2.7')).value;
      const first = frame.$('select[aria-label="生图模型"]').value;
      choose('select[aria-label="生图模型"]', model);
      await until(() => frame.$('[data-reskin-resolution]').value === '2K' && !frame.$('[data-reskin-quality]'), 3000, 'what this model has');
      choose('select[aria-label="生图模型"]', first);
      await until(() => frame.$('[data-reskin-resolution]').value === '4K' && frame.$('[data-reskin-quality]')?.value === 'max', 3000, 'the wish is kept');
      await frame.reload();
      await frame.wait('[data-reskin-resolution]', 20_000);
      await until(() => frame.$('[data-reskin-resolution]').value === '4K' && frame.$('[data-reskin-quality]')?.value === 'max', 5000, 'remembered');
    } finally { await setModels('none'); localStorage.removeItem('spine-reskin-last-detail'); localStorage.removeItem('spine-reskin-last-model'); }
  });
  await check('olderHostSaysToRestart', async () => {
    await setModels('old');
    try {
      await frame.goto('/reskin');
      await frame.wait('[data-reskin-detail-note]', 20_000);
      assert(/重启/u.test(frame.$('[data-reskin-detail-note]').textContent) && !frame.$('[data-reskin-resolution]'), 'nothing to choose that would not be sent');
    } finally { await setModels('none'); }
  });
  await check('claritySwitchesOnThePage', async () => {
    assert(sharpRunId, 'needs chosenDetailGoesWithEveryRequest');
    await frame.goto('/reskin?reskinFake');
    await frame.wait('[data-reskin-recent] li [data-reskin-recent-open]');
    const run = await storage.getRun(sharpRunId), runs = (await storage.listRuns()).slice(0, 30), at = runs.findIndex((entry) => entry.runId === sharpRunId);
    assert(run.status === 'done' && at >= 0, `${run.status} ${at}`);
    frame.$$('[data-reskin-recent] li [data-reskin-recent-open]')[at].click();
    const button = (text) => [...frame.$$('[data-reskin-clarity] button')].find((entry) => entry.textContent.includes(text));
    await until(() => button('2 倍清晰')?.getAttribute('aria-pressed') === 'true', 15_000, '2 倍清晰 is on');
    button('模板原尺寸').click();
    await until(() => button('模板原尺寸')?.getAttribute('aria-pressed') === 'true' && !button('模板原尺寸').disabled, 20_000, 'switched');
    assert((await storage.getRun(sharpRunId)).outputScale === 1, 'stored');
    button('2 倍清晰').click();
    await until(() => button('2 倍清晰')?.getAttribute('aria-pressed') === 'true' && !button('2 倍清晰').disabled, 20_000, 'and back');
    // The preview is drawn in the screen's own pixels.
    const canvas = await until(() => frame.$$('.rs-players canvas')[1], 10_000, 'the preview'), dpr = frame.win.devicePixelRatio;
    await until(() => Math.abs(canvas.width - canvas.clientWidth * dpr) <= dpr + 1, 10_000, `canvas ${canvas.width} for ${canvas.clientWidth} × ${dpr}`);
  });
}
