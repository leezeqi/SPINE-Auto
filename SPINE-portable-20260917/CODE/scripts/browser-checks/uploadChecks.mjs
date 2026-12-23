// 上传替换: the user's own picture of one part becomes a version of it, in the box and place that part has now.
// Run by reskinChecks.mjs; every run here is in fake mode or reuses one made with the fake provider.

export async function runUploadChecks({ check, frame, runner, storage, template, reference, startRun, unzipSync, decode, encode, assert, until, plays, robeRunOf, enabled, startComposer, choice, providerCalls }) {
  const { extractOriginalPart } = await import('/src/modules/reskin/core/atlasPage.ts');
  const { parseAtlasText } = await import('/src/modules/reskin/core/atlasWrite.ts');
  const { createImage, writeRect } = await import('/src/modules/reskin/core/image.ts');
  const { resizeRgba } = await import('/src/modules/reskin/core/resample.ts');
  const imageOf = async (blob) => decode(new Uint8Array(await blob.arrayBuffer()));
  const pngOf = (image) => new Blob([encode(image)], { type: 'image/png' });
  const same = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
  const regionOf = (id, name) => template(id).runtimeSets[0].parts.find((entry) => entry.regionName === name).region;
  const fakeRun = async (id = '205张让', extra = {}) => (await startRun({ template: template(id), reference, userPrompt: '', choice: null, fake: true, ...extra }, () => {})).runId;
  const weaponRef = pngOf({ width: 120, height: 360, rgba: (() => { const a = new Uint8Array(120 * 360 * 4); for (let y = 0; y < 360; y += 1) for (let x = 40; x < 80; x += 1) a.set([90, 50, 30, 255], (y * 120 + x) * 4); return a; })() });
  const download = async (runId, name) => imageOf(await runner.reskinPartPicture(runId, name));
  /** Every drawn pixel in one colour; alpha stays. */
  const recolour = (image, rgb) => { const out = { width: image.width, height: image.height, rgba: new Uint8Array(image.rgba) }; for (let at = 0; at < out.rgba.length; at += 4) if (out.rgba[at + 3] > 0) out.rgba.set(rgb, at); return out; };
  const pageBytes = async (runId) => [...new Uint8Array(await (await storage.getBlob(storage.blobKey.page(runId))).arrayBuffer())];
  const extraPages = async (runId) => Promise.all([1, 2, 3].map(async (index) => { const blob = await storage.getBlob(storage.blobKey.pageAt(runId, index)); return blob ? [...new Uint8Array(await blob.arrayBuffer())] : null; }));
  const atlasOf = async (runId) => { const blob = await storage.getBlob(storage.blobKey.atlas(runId)); return blob ? blob.text() : null; };
  const zipOf = async (runId) => unzipSync(new Uint8Array(await (await runner.exportReskinRunZip(runId)).arrayBuffer()));
  const rejects = async (promise) => { try { await promise; } catch (error) { return error.message; } return ''; };
  const partOf = async (runId, name) => (await runner.loadReskinRunView(runId)).parts.find((entry) => entry.regionName === name);

  await check('uploadPlainPart', async () => {
    const runId = await fakeRun();
    await runner.setReskinSharp(runId, false);
    const region = regionOf('205张让', 'yshou');
    const pageBefore = await imageOf(await storage.getBlob(storage.blobKey.page(runId))), extraBefore = await extraPages(runId), atlasBefore = await atlasOf(runId);
    if (atlasBefore) {
      const placed = parseAtlasText(atlasBefore).pages[0].regions.find((entry) => entry.name === 'yshou');
      assert(placed && placed.x === region.x && placed.y === region.y, 'the hand sits on the first page where the template has it');
    }
    const shown = await download(runId, 'yshou');
    assert(shown.width === region.originalWidth && shown.height === region.originalHeight, `the download is the part's box: ${shown.width}×${shown.height}`);
    // Painted green, with an opaque square where the part has no outline.
    const painted = recolour(shown, [20, 200, 40]);
    let square = null;
    for (let y = 0; y + 6 <= shown.height && !square; y += 1) for (let x = 0; x + 6 <= shown.width && !square; x += 1) {
      let empty = true;
      for (let dy = 0; dy < 6 && empty; dy += 1) for (let dx = 0; dx < 6 && empty; dx += 1) if (shown.rgba[((y + dy) * shown.width + x + dx) * 4 + 3] > 0) empty = false;
      if (empty) square = [x, y];
    }
    assert(square, 'the part has room outside its outline');
    for (let dy = 0; dy < 6; dy += 1) for (let dx = 0; dx < 6; dx += 1) painted.rgba.set([20, 200, 40, 255], ((square[1] + dy) * shown.width + square[0] + dx) * 4);
    const { record, notes } = await runner.uploadReskinPart(runId, 'yshou', pngOf(painted));
    const index = record.requests.length - 1, request = record.requests[index];
    assert(notes.includes('cut'), `notes ${notes}`);
    assert(record.picks.yshou === index && request.uploaded === true && request.status === 'received' && request.operationId === null && request.kind === 'repaint',
      JSON.stringify({ pick: record.picks.yshou, index, kind: request.kind, status: request.status, uploaded: request.uploaded }));
    const pageAfter = await imageOf(await storage.getBlob(storage.blobKey.page(runId))), back = extractOriginalPart(pageAfter, region);
    let solid = -1;
    for (let at = 0; at < shown.width * shown.height && solid < 0; at += 1) if (shown.rgba[at * 4 + 3] === 255) solid = at;
    const rgb = [...back.rgba.subarray(solid * 4, solid * 4 + 3)];
    assert(rgb.every((value, channel) => Math.abs(value - [20, 200, 40][channel]) <= 3), `the page shows the upload: ${rgb}`);
    assert(back.rgba[((square[1] + 2) * shown.width + square[0] + 2) * 4 + 3] === 0, 'what lay outside the outline is not there');
    for (let y = 0; y < pageAfter.height; y += 1) for (let x = 0; x < pageAfter.width; x += 1) {
      if (x >= region.x && x < region.x + region.packedWidth && y >= region.y && y < region.y + region.packedHeight) continue;
      const at = (y * pageAfter.width + x) * 4;
      if (!same([...pageAfter.rgba.subarray(at, at + 4)], [...pageBefore.rgba.subarray(at, at + 4)])) throw new Error(`the page changed outside the hand at ${x},${y}`);
    }
    assert(JSON.stringify(await extraPages(runId)) === JSON.stringify(extraBefore) && (await atlasOf(runId)) === atlasBefore, 'other pages and the atlas stay');
    const part = await partOf(runId, 'yshou');
    assert(part.current === index && JSON.stringify(part.uploadedVersions) === JSON.stringify([index]) && part.isNew, JSON.stringify({ current: part.current, uploaded: part.uploadedVersions, isNew: part.isNew }));
  });

  await check('uploadRoundTripKeepsTheOutput', async () => {
    const runId = await fakeRun();
    await runner.setReskinSharp(runId, false);
    const before = await pageBytes(runId), atlasBefore = await atlasOf(runId);
    const { notes } = await runner.uploadReskinPart(runId, 'yshou', await runner.reskinPartPicture(runId, 'yshou'));
    assert(notes.length === 0, `notes ${notes}`);
    assert(same(await pageBytes(runId), before) && (await atlasOf(runId)) === atlasBefore, 'the same page and atlas');
  });

  await check('uploadSharpUsesTheDetail', async () => {
    const runId = await fakeRun();
    if ((await storage.getRun(runId)).outputScale !== 2) await runner.setReskinSharp(runId, true);
    const region = regionOf('205张让', 'yshou'), shown = await download(runId, 'yshou');
    assert(shown.width === region.originalWidth * 2 && shown.height === region.originalHeight * 2, `the download is twice the box: ${shown.width}×${shown.height}`);
    const fine = { width: shown.width, height: shown.height, rgba: new Uint8Array(shown.rgba) };
    for (let y = 0; y < fine.height; y += 1) for (let x = 0; x < fine.width; x += 1) { const at = (y * fine.width + x) * 4; if (fine.rgba[at + 3] > 0) fine.rgba.set((x + y) % 2 ? [250, 250, 250] : [5, 5, 5], at); }
    await runner.uploadReskinPart(runId, 'yshou', pngOf(fine));
    const part = decode((await zipOf(runId))['parts/yshou.png']);
    assert(part.width === shown.width && part.height === shown.height, `parts/yshou.png ${part.width}×${part.height}`);
    let pairs = 0;
    for (let at = 0; at + 1 < part.width * part.height && pairs < 50; at += 1) {
      if ((at + 1) % part.width === 0 || part.rgba[at * 4 + 3] !== 255 || part.rgba[at * 4 + 7] !== 255) continue;
      assert(Math.abs(part.rgba[at * 4] - part.rgba[at * 4 + 4]) > 200, `neighbours stay apart at ${at % part.width},${Math.floor(at / part.width)}`);
      pairs += 1;
    }
    assert(pairs >= 20, `${pairs} pairs checked`);
  });

  await check('uploadWidenedPart', async () => {
    const runId = robeRunOf();
    assert(runId, 'needs widenedRunReachesTheOutput');
    const record = await storage.getRun(runId), want = record.widen.parts.yxiaobi, by = record.outputScale === 2 ? 2 : 1;
    const shown = await download(runId, 'yxiaobi');
    assert(shown.width === want.width * by && shown.height === want.height * by, `the download is the widened box: ${shown.width}×${shown.height} for ${want.width}×${want.height}`);
    const { record: after } = await runner.uploadReskinPart(runId, 'yxiaobi', pngOf(recolour(shown, [200, 30, 160])));
    const index = after.requests.length - 1, version = await imageOf(await storage.getBlob(storage.blobKey.version(runId, index, 'yxiaobi')));
    assert(version.width === want.width && version.height === want.height, `version ${version.width}×${version.height}`);
    const view = await runner.loadReskinRunView(runId);
    const placed = parseAtlasText(view.runtime.atlasText).pages.flatMap((page) => page.regions).find((entry) => entry.name === 'yxiaobi');
    assert(placed.packedWidth >= want.width && placed.packedHeight >= want.height, `in the atlas ${placed.packedWidth}×${placed.packedHeight}`);
    await plays('205张让', view.runtime);
  });

  await check('uploadTwiceAndUndo', async () => {
    const runId = await fakeRun();
    const shown = await runner.reskinPartPicture(runId, 'yshou');
    const first = (await runner.uploadReskinPart(runId, 'yshou', shown)).record.requests.length - 1;
    const second = (await runner.uploadReskinPart(runId, 'yshou', pngOf(recolour(await imageOf(shown), [10, 10, 220])))).record.requests.length - 1;
    const part = await partOf(runId, 'yshou');
    assert(JSON.stringify(part.uploadedVersions) === JSON.stringify([first, second]) && part.current === second, JSON.stringify(part.uploadedVersions));
    assert((await runner.undoReskinRepaint(runId)).picks.yshou === first, 'undo goes back to the first upload');
    assert((await runner.chooseReskinPartVersion(runId, 'yshou', second)).picks.yshou === second, 'the second can be picked again');
    const zip = await zipOf(runId), manifest = JSON.parse(new TextDecoder().decode(zip['manifest.json']));
    assert(manifest.requests[second].uploaded === true && manifest.requests[0].uploaded === undefined && zip['parts/yshou.png'], 'the manifest marks uploads');
  });

  await check('uploadOnlyAtTheEditSteps', async () => {
    const picture = pngOf({ width: 8, height: 8, rgba: new Uint8Array(8 * 8 * 4).fill(200) });
    const prepared = await runner.prepareReskinRun({ template: template('205张让'), reference, userPrompt: '', choice: null, fake: true });
    const atSheets = await rejects(runner.uploadReskinPart(prepared.runId, 'yshou', picture));
    assert(atSheets === 'RESKIN_RUN_NOT_READY', `at ①: ${atSheets}`);
    assert((await storage.getRun(prepared.runId)).requests.length === prepared.requests.length, 'nothing stored at ①');
    await runner.discardPreparedRun(prepared.runId);
    const runId = await fakeRun();
    await runner.setReskinCheckpoint(runId, 'preview');
    await runner.setReskinCheckpoint(runId, 'done');
    const done = await storage.getRun(runId), afterDone = await rejects(runner.uploadReskinPart(runId, 'yshou', picture));
    assert(afterDone === 'RESKIN_RUN_NOT_READY' && (await storage.getRun(runId)).requests.length === done.requests.length, `once done: ${afterDone}`);
  });

  // 205张让's head is a region attachment: with no mesh to follow its outline, the skeleton says only where the head is and how large.
  await check('uploadHeadKeepsItsPlace', async () => {
    const runId = await fakeRun();
    await runner.setReskinSharp(runId, false);
    const before = await runner.loadReskinRunView(runId), head = before.parts.find((entry) => entry.regionName === 'tou');
    assert(head.adjustable, 'the head has its own outline to begin with');
    const shown = await download(runId, 'tou');
    assert(shown.width === head.width && shown.height === head.height, `the download is the head's box: ${shown.width}×${shown.height} for ${head.width}×${head.height}`);
    // Smaller and blue: measured again it would be enlarged and moved, as a head drawn too small is.
    const small = createImage(shown.width, shown.height), shrunk = recolour(resizeRgba(shown, Math.round(shown.width * 0.7), Math.round(shown.height * 0.7)), [40, 60, 200]);
    writeRect(small, shrunk, Math.round((shown.width - shrunk.width) / 2), Math.round((shown.height - shrunk.height) / 2));
    const { record } = await runner.uploadReskinPart(runId, 'tou', pngOf(small));
    const request = record.requests[record.requests.length - 1];
    assert(request.kind === 'repaint' && request.heads === true && request.uploaded === true && 'headFit' in request, JSON.stringify({ kind: request.kind, heads: request.heads, headFit: request.headFit }));
    const after = await runner.loadReskinRunView(runId);
    assert(same([...after.runtime.skeleton], [...before.runtime.skeleton]), 'the head stays where it was, as large as it was');
    assert(after.parts.find((entry) => entry.regionName === 'tou').adjustable, 'the head sliders stay');
    await runner.setReskinHead(runId, { size: 120 });
    assert(!same([...(await runner.loadReskinRunView(runId)).runtime.skeleton], [...before.runtime.skeleton]), '头部大小 still moves it');
  });

  await check('uploadWeaponKeepsItsGrip', async () => {
    const runId = await fakeRun('205张让', { weaponReference: weaponRef });
    await runner.setReskinSharp(runId, false);
    const weapon = await partOf(runId, 'fuchen1');
    assert(weapon.shapedVersions.includes(weapon.current), 'the fake run gave the weapon a new shape');
    const placesBefore = (await runner.weaponPlacesOf(runId))(100, 0), shown = await download(runId, 'fuchen1');
    // A third of the weapon taken off along its length: measured again it would be moved on the grip and made longer.
    const shorter = { width: shown.width, height: shown.height, rgba: new Uint8Array(shown.rgba) }, alongX = shown.width >= shown.height;
    for (let y = 0; y < shorter.height; y += 1) for (let x = 0; x < shorter.width; x += 1) if (alongX ? x < shorter.width * 0.3 : y < shorter.height * 0.3) shorter.rgba[(y * shorter.width + x) * 4 + 3] = 0;
    const { record } = await runner.uploadReskinPart(runId, 'fuchen1', pngOf(shorter));
    const request = record.requests[record.requests.length - 1];
    assert(request.kind === 'weapon' && request.uploaded === true && request.weapon?.fitted === true, JSON.stringify({ kind: request.kind, weapon: request.weapon }));
    const near = (a, b) => a.length === b.length && a.every((place, index) => ['x', 'y', 'rotation', 'width', 'height'].every((key) => Math.abs(place[key] - b[index][key]) <= 0.01));
    const placesAfter = (await runner.weaponPlacesOf(runId))(100, 0);
    assert(near(placesAfter, placesBefore), `held where it was: ${JSON.stringify(placesAfter[0])} vs ${JSON.stringify(placesBefore[0])}`);
    await runner.setReskinWeapon(runId, { size: 120 });
    const bigger = (await runner.weaponPlacesOf(runId))(120, 0);
    assert(Math.abs(bigger[0].width / placesBefore[0].width - 1.2) < 0.012, `武器大小 still sizes it: ${bigger[0].width / placesBefore[0].width}`);
  });

  // 505魔神马超's staff is 992 px: an upload of it must stay usable however large 武器大小 makes it.
  await check('uploadedWeaponSurvivesALargeSize', async () => {
    const runId = await fakeRun('505魔神马超', { weaponReference: weaponRef }), weapon = await partOf(runId, 'gunzi');
    assert(weapon.shapedVersions.includes(weapon.current), 'the fake run gave the staff a new shape');
    const { record } = await runner.uploadReskinPart(runId, 'gunzi', await runner.reskinPartPicture(runId, 'gunzi'));
    const index = record.requests.length - 1;
    for (const size of [200, 300]) {
      const after = await runner.setReskinWeapon(runId, { size });
      assert(after.requests[index].status === 'received' && after.picks.gunzi === index, `at ${size} %: ${after.requests[index].status} ${after.requests[index].errorCode}, pick ${after.picks.gunzi}`);
    }
  });

  await check('uploadClearsAnOldInterruption', async () => {
    // An interrupted redraw's notice stays with the run until something else changes it: an upload must not leave it in front of its own notes.
    const runId = await fakeRun(), run = await storage.getRun(runId);
    run.errorCode = 'RESKIN_REPAINT_INTERRUPTED';
    await storage.saveRun(run);
    const { record } = await runner.uploadReskinPart(runId, 'yshou', await runner.reskinPartPicture(runId, 'yshou'));
    assert(record.errorCode === null && (await storage.getRun(runId)).errorCode === null, `errorCode ${record.errorCode}`);
  });

  await check('reloadedRunKeepsItsUploads', async () => {
    const runId = await fakeRun(), names = ['yshou', 'tou', 'fuchen1'];
    for (const name of names) await runner.uploadReskinPart(runId, name, pngOf(recolour(await download(runId, name), [30, 160, 200])));
    const before = await runner.loadReskinRunView(runId), { picks } = await storage.getRun(runId);
    // Another page load: nothing is in memory, everything comes from the record.
    await frame.goto('/');
    const fresh = await frame.import('/src/modules/reskin/runner.ts');
    for (const name of names) { await fresh.chooseReskinPartVersion(runId, name, -1); await fresh.chooseReskinPartVersion(runId, name, picks[name]); }
    const after = await fresh.loadReskinRunView(runId);
    assert(same([...after.runtime.skeleton], [...before.runtime.skeleton]) && after.runtime.atlasText === before.runtime.atlasText, 'the same skeleton and atlas');
    const pages = async (view) => Promise.all(Object.values(view.runtime.pages).map(async (blob) => [...new Uint8Array(await blob.arrayBuffer())]));
    const [a, b] = [await pages(before), await pages(after)];
    assert(a.length === b.length && a.every((page, index) => same(page, b[index])), 'the same pages');
  });

  await check('pagePartUpload', async () => {
    await startComposer('205张让');
    (await enabled('开始换皮')).click();
    (await enabled('开始生成')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    const tile = (name) => until(() => { const element = frame.$(`[data-reskin-part="${name}"]`); return element && !element.disabled ? element : null; }, 30_000, `${name} tile`);
    (await tile('yshou')).click();
    await frame.waitButton('下载这个部件');
    await frame.waitButton('上传替换');
    await frame.waitText('在下载的图上改好再传回来，大小比例一样就正好对上；不发请求。');
    const [run0] = await storage.listRuns(), shown = await download(run0.runId, 'yshou');
    // The panel takes one change at a time: wait until the last one is saved before giving the next file.
    const ready = () => until(() => { const button = frame.$('[data-reskin-part-upload]'); return button && !button.disabled ? button : null; }, 60_000, '上传替换 enabled');
    let sentAt = 0;
    const upload = async (bytes, name) => { await ready(); sentAt = Date.now(); frame.setFile('[data-reskin-part-upload-input]', bytes, name); };
    // What the page and the record show when a wait runs out, so a slow page can be told from a stuck one.
    const after = async (test, what, timeout = 60_000) => {
      try { return await until(test, timeout, what); }
      catch (error) {
        const run = await storage.getRun(run0.runId), versions = frame.$$('.rs-versions button').map((button) => button.textContent + (button.getAttribute('aria-pressed') === 'true' ? '*' : '')).join('/');
        throw new Error(`${error.message} ${Date.now() - sentAt} ms after the file; status: ${frame.$('.rs-status')?.innerText ?? '(none)'}; record: ${run.status}/${run.checkpoint} ${run.errorCode}, ${run.requests.filter((request) => request.uploaded).length} uploads, pick ${run.picks.yshou}; panel busy: ${frame.$('[data-reskin-part-upload]')?.disabled}; versions: ${versions}`);
      }
    };
    await upload(encode(recolour(shown, [20, 200, 40])), 'yshou.png');
    await after(() => frame.buttons('我上传的').find((button) => button.getAttribute('aria-pressed') === 'true'), '我上传的 is chosen');
    await after(() => (frame.$('.rs-undo')?.textContent ?? '').includes('刚把 yshou 换成了你上传的图'), 'the undo banner names the upload', 10_000);
    assert(frame.$('[data-reskin-part="yshou"]').getAttribute('aria-pressed') === 'true', 'the part stays chosen');
    await upload(encode(recolour(shown, [10, 10, 220])), 'yshou-2.png');
    await after(() => frame.buttons('我上传的 1').length && frame.buttons('我上传的 2').length, 'two uploads are told apart');
    await upload(encode({ width: shown.width, height: shown.height, rgba: new Uint8Array(shown.width * shown.height * 4).fill(255) }), 'flat.png');
    await after(() => (frame.doc?.body?.innerText ?? '').includes('这张图没有透明背景，已经按这个部件的轮廓裁好。'), 'the opaque note');
    await upload(new Uint8Array([1, 2, 3]), 'broken.png');
    await after(() => (frame.doc?.body?.innerText ?? '').includes('这张图读不出来，换一张 PNG、JPG 或 WebP。'), 'the unreadable message');
    (await tile('tou')).click();
    await until(() => !frame.buttons('上传替换').length, 5000, 'no upload while two parts are chosen');
  });

  await check('uploadRejectsBadFiles', async () => {
    const runId = await fakeRun(), before = (await storage.getRun(runId)).requests.length;
    for (const [blob, code] of [
      [new Blob([new Uint8Array(21 * 1024 * 1024)], { type: 'image/png' }), 'RESKIN_UPLOAD_TOO_LARGE'],
      [new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), 'RESKIN_UPLOAD_UNREADABLE'],
      [pngOf({ width: 64, height: 64, rgba: new Uint8Array(64 * 64 * 4) }), 'RESKIN_UPLOAD_EMPTY'],
    ]) {
      const refused = await rejects(runner.uploadReskinPart(runId, 'yshou', blob));
      assert(refused === code, `${code}: ${refused}`);
    }
    assert((await storage.getRun(runId)).requests.length === before, 'nothing stored');
  });

  await check('earlyStepsAcceptReferenceImage', async () => {
    const deps = { ...runner.defaultReskinDeps, pollMs: 50 };
    const extraRef = pngOf({ width: 96, height: 96, rgba: (() => { const a = new Uint8Array(96 * 96 * 4); for (let i = 0; i < a.length; i += 4) a.set([30, 140, 220, 255], i); return a; })() });
    const before = (await providerCalls()).length;
    const prepared = await runner.prepareReskinRun({ template: template('217双刀兵'), reference, userPrompt: '', choice, fake: false, design: true });
    let record = await runner.generateDesign(prepared.runId, choice, () => {}, deps);
    // Unreadable reference leaves the run untouched without creating a pending request.
    const badDesign = await rejects(runner.redrawDesign(record.runId, '改袖子', choice, () => {}, deps, new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })));
    assert(badDesign === 'RESKIN_PART_REFERENCE_UNREADABLE', `bad design ref: ${badDesign}`);
    assert((await storage.getRun(record.runId)).requests.length === record.requests.length, 'nothing added on unreadable design ref');
    // Valid reference image is sent as reskin-part-reference.
    record = await runner.redrawDesign(record.runId, '参考图改袖子', choice, () => {}, deps, extraRef);
    assert(record.requests.filter((r) => r.kind === 'design' && r.status === 'received').length === 2, 'second design received');
    record = await runner.acceptDesign(record.runId);
    // Unreadable pose reference leaves no pending pose request.
    const badPose = await rejects(runner.drawPose(record.runId, '改脸', choice, () => {}, deps, new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })));
    assert(badPose === 'RESKIN_PART_REFERENCE_UNREADABLE', `bad pose ref: ${badPose}`);
    assert((await storage.getRun(record.runId)).requests.filter((r) => r.kind === 'pose').length === 0, 'nothing added on unreadable pose ref');
    // Valid pose reference is sent as reskin-part-reference after guide and design.
    record = await runner.drawPose(record.runId, '参考图改衣摆', choice, () => {}, deps, extraRef);
    record = await runner.acceptPose(record.runId);
    // Exploded sheet also accepts optional adjustment reference.
    record = await runner.generateExplodedSheet(record.runId, '披风单独拆开', choice, () => {}, deps, extraRef);
    const calls = (await providerCalls()).slice(before);
    assert(calls.length === 4, `expected 4 calls, got ${calls.length}: ${JSON.stringify(calls.map((c) => c.outputKind))}`);
    assert(JSON.stringify(calls[0].references) === JSON.stringify(['reskin-target-character']), `call 0: ${calls[0].references}`);
    assert(JSON.stringify(calls[1].references) === JSON.stringify(['reskin-target-character', 'reskin-part-reference']), `call 1: ${calls[1].references}`);
    assert(JSON.stringify(calls[2].references) === JSON.stringify(['reskin-assembly-guide', 'reskin-design-sheet', 'reskin-part-reference']), `call 2: ${calls[2].references}`);
    assert(calls[3].outputKind === 'reskin-exploded' && JSON.stringify(calls[3].references) === JSON.stringify(['reskin-design-sheet', 'reskin-part-reference']), `call 3: ${JSON.stringify(calls[3])}`);
  });

  await check('earlyStepsAndSheetsSupportDirectReplace', async () => {
    const makeSolid = (w, h, rgba) => {
      const data = new Uint8Array(w * h * 4);
      for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
      return pngOf({ width: w, height: h, rgba: data });
    };
    const prepared = await runner.prepareReskinRun({ template: template('205张让'), reference, userPrompt: '', choice: null, fake: true, design: true });
    let record = await runner.generateDesign(prepared.runId, null, () => {});
    // Direct replace design sheet on the design step.
    const badDesign = await rejects(runner.uploadDesignSheet(record.runId, new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })));
    assert(badDesign === 'RESKIN_DESIGN_REFERENCE_UNREADABLE', `bad design upload: ${badDesign}`);
    record = await runner.uploadDesignSheet(record.runId, makeSolid(320, 200, [40, 120, 220, 255]));
    const uploadedDesignIdx = record.requests.length - 1;
    assert(record.requests[uploadedDesignIdx].uploaded === true && record.requests[uploadedDesignIdx].fromStep === true, 'design upload marked fromStep');
    let view = await runner.loadReskinRunView(record.runId);
    assert(view.designs.length === 2 && view.designs[1].uploaded === true, `designs ${JSON.stringify(view.designs.map((d) => ({ i: d.index, u: d.uploaded })))}`);
    // Accept the uploaded design sheet -> pose step -> direct replace pose BEFORE drawing one!
    record = await runner.acceptDesign(record.runId, uploadedDesignIdx);
    assert(record.checkpoint === 'pose' && record.design === uploadedDesignIdx, 'accepted uploaded design');
    record = await runner.uploadPoseImage(record.runId, makeSolid(300, 500, [180, 70, 90, 255]));
    const uploadedPoseIdx = record.requests.length - 1;
    assert(record.requests[uploadedPoseIdx].uploaded === true && record.requests[uploadedPoseIdx].fromStep === true, 'pose upload marked fromStep');
    const framedPose = await imageOf(await storage.getBlob(storage.blobKey.result(record.runId, uploadedPoseIdx)));
    assert(framedPose.width === framedPose.height, `uploaded pose framed square: ${framedPose.width}x${framedPose.height}`);
    record = await runner.acceptPose(record.runId, uploadedPoseIdx);
    assert(record.checkpoint === 'sheets' && record.pose === uploadedPoseIdx, 'accepted uploaded pose');
    // Unlike composer-only uploads, step-uploaded pose CAN go back to the pose step!
    record = await runner.backToPose(record.runId);
    assert(record.checkpoint === 'pose', 'returned to pose step after step-uploaded pose');
    record = await runner.acceptPose(record.runId, uploadedPoseIdx);
    // repeatFromDesign preserves both AI-drawn and step-uploaded design sheets.
    const repeated = await runner.repeatFromDesign(record.runId);
    assert((await runner.loadReskinRunView(repeated.runId)).designs.length === 2, 'repeatFromDesign kept uploaded design');
    await runner.deleteReskinRun(repeated.runId);
    // Generate sheets, then test whole-sheet direct replace (including 2× outputScale and undo) and exploded direct replace.
    record = await runner.generateReskinRun(record.runId, null, () => {});
    assert(record.checkpoint === 'generated', `generated: ${record.checkpoint}`);
    view = await runner.loadReskinRunView(record.runId);
    const currentSheetImg = await imageOf(view.sheets[0].current);
    const recolouredSheet = pngOf(recolour(currentSheetImg, [20, 190, 80]));
    const picksBefore = { ...record.picks };
    record = await runner.uploadReskinSheet(record.runId, 0, recolouredSheet);
    const sheetUploadIdx = record.requests.length - 1;
    assert(record.requests[sheetUploadIdx].uploaded === true && record.picks.yshou === sheetUploadIdx, 'whole sheet upload updated picks');
    const undone = await runner.undoReskinRepaint(record.runId);
    assert(undone.picks.yshou === picksBefore.yshou, 'undo restored picks after whole sheet replace');
    // Direct replace exploded sheet: opaque image auto-keys; transparent image keeps alpha; empty image rejected.
    const emptyExploded = await rejects(runner.uploadExplodedSheet(record.runId, makeSolid(64, 64, [0, 0, 0, 0])));
    assert(emptyExploded === 'RESKIN_UPLOAD_EMPTY', `empty exploded: ${emptyExploded}`);
    const opaqueExploded = pngOf({
      width: 128, height: 96,
      rgba: (() => {
        const a = new Uint8Array(128 * 96 * 4);
        for (let y = 0; y < 96; y += 1) for (let x = 0; x < 128; x += 1) {
          const inside = x >= 32 && x < 96 && y >= 24 && y < 72;
          a.set(inside ? [200, 40, 60, 255] : [30, 220, 50, 255], (y * 128 + x) * 4);
        }
        return a;
      })(),
    });
    record = await runner.uploadExplodedSheet(record.runId, opaqueExploded);
    const explodedView = (await runner.loadReskinRunView(record.runId)).exploded;
    assert(explodedView.length === 1 && explodedView[0].uploaded === true && explodedView[0].transparent, 'exploded upload stored with transparent cutout');
    const cutout = await imageOf(explodedView[0].transparent);
    assert(cutout.rgba[3] === 0 && cutout.rgba[(48 * 128 + 64) * 4 + 3] === 255, 'opaque exploded background keyed out');
  });

  await check('pageEarlyStepReferenceAndReplace', async () => {
    await startComposer('205张让');
    (await until(() => frame.$('[data-reskin-design-toggle]'), 5000, 'design checkbox')).click();
    (await enabled('生成设定图')).click();
    await frame.wait('[data-reskin-step="design"] img[alt="设定图"]', 60_000);
    const sampleBytes = encode({ width: 128, height: 96, rgba: (() => { const a = new Uint8Array(128 * 96 * 4); for (let i = 0; i < a.length; i += 4) a.set([180, 90, 40, 255], i); return a; })() });
    // Design step: broken ref reports error & keeps preview; valid ref clears after redraw; direct replace adds 我上传的.
    frame.setFile('[data-reskin-design-reference-input]', new Uint8Array([1, 2, 3]), 'broken.png');
    await frame.wait('[data-reskin-design-reference-preview]', 5000);
    (await enabled('再画一次')).click();
    await frame.waitText('参考图读不出来，换一张 PNG 或 JPG。', 15_000);
    assert(frame.$('[data-reskin-design-reference-preview]'), 'broken design ref kept for retry');
    frame.setFile('[data-reskin-design-reference-input]', sampleBytes, 'ref.png');
    (await enabled('再画一次')).click();
    await until(() => !frame.$('[data-reskin-design-reference-preview]'), 60_000, 'design ref cleared after redraw');
    frame.setFile('[data-reskin-design-replace-input]', sampleBytes, 'my-design.png');
    await until(() => frame.buttons('我上传的').find((b) => b.getAttribute('aria-pressed') === 'true'), 30_000, 'uploaded design active');
    await frame.waitText('已直接替换设定图', 10_000);
    (await enabled('满意，下一步')).click();
    // Pose step: attach ref for first generation, then direct replace pose image.
    await frame.wait('[data-reskin-step="pose"] img[alt="模板姿势"]', 60_000);
    frame.setFile('[data-reskin-pose-reference-input]', sampleBytes, 'pose-ref.png');
    await frame.wait('[data-reskin-pose-reference-preview]', 5000);
    (await enabled('生成同姿势图')).click();
    await frame.wait('[data-reskin-step="pose"] img[alt="同姿势图"]', 60_000);
    await until(() => !frame.$('[data-reskin-pose-reference-preview]'), 15_000, 'pose ref cleared after draw');
    frame.setFile('[data-reskin-pose-replace-input]', sampleBytes, 'my-pose.png');
    await until(() => frame.buttons('我上传的').find((b) => b.getAttribute('aria-pressed') === 'true'), 30_000, 'uploaded pose active');
    await frame.waitText('已直接替换同姿势图', 10_000);
    (await enabled('满意，下一步')).click();
    await frame.wait('[data-reskin-step="sheets"]', 60_000);
    assert(frame.buttons('返回同姿势图').length === 1, 'step-uploaded pose can return to pose step');
    (await enabled('开始生成')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    // Whole-sheet direct replace on generated step + undo.
    const [run] = await storage.listRuns();
    const curSheet = await (await runner.loadReskinRunView(run.runId)).sheets[0].current.arrayBuffer();
    frame.setFile('[data-reskin-sheet-replace-input="0"]', new Uint8Array(curSheet), 'sheet1.png');
    await frame.wait('.rs-undo', 60_000);
    await until(() => (frame.$('.rs-undo')?.textContent ?? '').includes('换成了你上传的图'), 10_000, 'sheet upload undo banner');
    frame.within('.rs-undo button', '撤销').click();
    await frame.gone('.rs-undo', 30_000);
    // Exploded panel: open, upload ref + generate, then direct replace.
    frame.$('[data-reskin-exploded] .rs-exploded-toggle').click();
    await frame.wait('[data-reskin-exploded-reference-input]', 5000);
    frame.setFile('[data-reskin-exploded-reference-input]', sampleBytes, 'exp-ref.png');
    await frame.wait('[data-reskin-exploded-reference-preview]', 5000);
    frame.$('[data-reskin-exploded-generate]').click();
    await frame.wait('[data-reskin-exploded-image]', 60_000);
    await until(() => !frame.$('[data-reskin-exploded-reference-preview]'), 15_000, 'exploded ref cleared');
    frame.setFile('[data-reskin-exploded-replace-input]', sampleBytes, 'my-exploded.png');
    await until(() => frame.$$('[data-reskin-exploded] .rs-versions button').some((b) => b.textContent === '我上传的'), 30_000, 'uploaded exploded version shown');
  });
}
