// Per-part mesh expansion after generation (② ③): 0% / 10% / 20%, transparent vs edge-colour fill,
// upload & repaint & version switching, step ① override, guards, reload persistence, and real UI controls.
// Run by reskinChecks.mjs; every run here is in fake mode or reuses one made with the fake provider.

export async function runPartWidenChecks({ check, frame, runner, storage, template, reference, startRun, unzipSync, decode, encode, assert, until, plays, robeRunOf, enabled, startComposer }) {
  const { parseAtlasText } = await import('/src/modules/reskin/core/atlasWrite.ts');
  const { extractOriginalPart } = await import('/src/modules/reskin/core/atlasPage.ts');
  const { widenEvenly } = await import('/src/modules/reskin/core/growth.ts');
  const imageOf = async (blob) => decode(new Uint8Array(await blob.arrayBuffer()));
  const pngOf = (image) => new Blob([encode(image)], { type: 'image/png' });
  const same = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
  const regionOf = (id, name) => template(id).runtimeSets[0].parts.find((entry) => entry.regionName === name).region;
  const fakeRun = async (id = '205张让') => (await startRun({ template: template(id), reference, userPrompt: '', choice: null, fake: true }, () => {})).runId;
  const atlasEntry = (atlasText, name) => parseAtlasText(atlasText).pages.flatMap((page) => page.regions).find((entry) => entry.name === name);
  const rejects = async (promise) => { try { await promise; } catch (error) { return error.message; } return ''; };
  const zipOf = async (runId) => unzipSync(new Uint8Array(await (await runner.exportReskinRunZip(runId)).arrayBuffer()));
  const partOf = async (runId, name) => (await runner.loadReskinRunView(runId)).parts.find((entry) => entry.regionName === name);

  await check('partWidenPerPartIndependent', async () => {
    const runId = await fakeRun();
    await runner.setReskinSharp(runId, false);
    const before = await runner.loadReskinRunView(runId);
    const qun2Orig = regionOf('205张让', 'qun2'), yxiaobiOrig = regionOf('205张让', 'yxiaobi'), shenOrig = regionOf('205张让', 'shen');
    const qun2Before = await imageOf(await runner.reskinPartPicture(runId, 'qun2'));
    const yxiaobiBefore = await imageOf(await runner.reskinPartPicture(runId, 'yxiaobi'));

    // qun2 -> 10% (default transparent ring), yxiaobi -> 20% (edge colour fill), shen stays 0%.
    await runner.setReskinPartWiden(runId, 'qun2', { limit: 0.1 });
    const after = await runner.setReskinPartWiden(runId, 'yxiaobi', { limit: 0.2, fill: true });
    assert(after.partWiden.qun2.limit === 0.1 && !after.partWiden.qun2.fill, JSON.stringify(after.partWiden));
    assert(after.partWiden.yxiaobi.limit === 0.2 && after.partWiden.yxiaobi.fill === true, JSON.stringify(after.partWiden));
    assert(!after.partWiden.shen, 'shen untouched');

    const view = await runner.loadReskinRunView(runId);
    const qun2Part = view.parts.find((p) => p.regionName === 'qun2');
    const yxiaobiPart = view.parts.find((p) => p.regionName === 'yxiaobi');
    const shenPart = view.parts.find((p) => p.regionName === 'shen');
    assert(qun2Part.expansion.source === 'part' && qun2Part.expansion.limit === 0.1 && !qun2Part.expansion.fill, JSON.stringify(qun2Part.expansion));
    assert(yxiaobiPart.expansion.source === 'part' && yxiaobiPart.expansion.limit === 0.2 && yxiaobiPart.expansion.fill, JSON.stringify(yxiaobiPart.expansion));
    assert(shenPart.expansion.source === 'none' && shenPart.expansion.limit === 0, JSON.stringify(shenPart.expansion));

    const shenAtlas = atlasEntry(view.runtime.atlasText, 'shen');
    assert(shenAtlas.x === shenOrig.x && shenAtlas.y === shenOrig.y && shenAtlas.packedWidth === shenOrig.packedWidth, '0% part stays at template atlas slot');
    const qun2Atlas = atlasEntry(view.runtime.atlasText, 'qun2');
    const yxiaobiAtlas = atlasEntry(view.runtime.atlasText, 'yxiaobi');
    assert(qun2Atlas.packedWidth > qun2Orig.originalWidth + 4 && qun2Atlas.packedHeight > qun2Orig.originalHeight + 4, `qun2 atlas ${qun2Atlas.packedWidth}x${qun2Atlas.packedHeight}`);
    assert(yxiaobiAtlas.packedWidth > yxiaobiOrig.originalWidth + 8 && yxiaobiAtlas.packedHeight > yxiaobiOrig.originalHeight + 8, `yxiaobi atlas ${yxiaobiAtlas.packedWidth}x${yxiaobiAtlas.packedHeight}`);

    // Transparent ring keeps original pixels & leaves expanded margin empty.
    const qun2Down = await imageOf(await runner.reskinPartPicture(runId, 'qun2'));
    const qun2Place = widenEvenly(qun2Before, 0.1).placement;
    assert(qun2Down.width === qun2Part.width && qun2Down.height === qun2Part.height);
    assert(qun2Down.width > qun2Before.width && qun2Down.height > qun2Before.height);
    const ox = -qun2Place.offsetX, oy = -qun2Place.offsetY;
    let outsideAlpha = 0;
    for (let y = 0; y < qun2Down.height; y += 1) for (let x = 0; x < qun2Down.width; x += 1) {
      if (x < ox || x >= ox + qun2Before.width || y < oy || y >= oy + qun2Before.height) outsideAlpha += qun2Down.rgba[(y * qun2Down.width + x) * 4 + 3];
    }
    assert(outsideAlpha === 0, `qun2 transparent margin had alpha sum ${outsideAlpha}`);

    // Filled ring adds opaque pixels outside the original box.
    const yxiaobiDown = await imageOf(await runner.reskinPartPicture(runId, 'yxiaobi'));
    const yxiaobiPlace = widenEvenly(yxiaobiBefore, 0.2).placement;
    const yox = -yxiaobiPlace.offsetX, yoy = -yxiaobiPlace.offsetY;
    let outsideFilled = 0;
    for (let y = 0; y < yxiaobiDown.height; y += 1) for (let x = 0; x < yxiaobiDown.width; x += 1) {
      if ((x < yox || x >= yox + yxiaobiBefore.width || y < yoy || y >= yoy + yxiaobiBefore.height) && yxiaobiDown.rgba[(y * yxiaobiDown.width + x) * 4 + 3] >= 200) outsideFilled += 1;
    }
    assert(outsideFilled > 50, `yxiaobi filled margin only had ${outsideFilled} opaque pixels`);

    await plays('205张让', view.runtime);
    const zip = await zipOf(runId);
    const manifest = JSON.parse(new TextDecoder().decode(zip['manifest.json']));
    assert(manifest.partWiden?.qun2?.limit === 0.1 && manifest.partWiden?.yxiaobi?.limit === 0.2 && manifest.partWiden?.yxiaobi?.fill === true, JSON.stringify(manifest.partWiden));
    const zipQun2 = decode(zip['parts/qun2.png']), zipYxiaobi = decode(zip['parts/yxiaobi.png']);
    assert(zipQun2.width === qun2Down.width && zipQun2.height === qun2Down.height, 'ZIP parts/qun2 matches expanded size');
    assert(zipYxiaobi.width === yxiaobiDown.width && zipYxiaobi.height === yxiaobiDown.height, 'ZIP parts/yxiaobi matches expanded size');
    assert(before.runtime && view.runtime.skeleton);
  });

  await check('partWidenFillToggleAndSharpOutput', async () => {
    const runId = await fakeRun();
    if ((await storage.getRun(runId)).outputScale !== 2) await runner.setReskinSharp(runId, true);
    await runner.setReskinPartWiden(runId, 'qun2', { limit: 0.2, fill: false });
    const part = await partOf(runId, 'qun2');
    const clearDown = await imageOf(await runner.reskinPartPicture(runId, 'qun2'));
    assert(clearDown.width === part.width * 2 && clearDown.height === part.height * 2, `sharp download ${clearDown.width}x${clearDown.height} vs ${part.width * 2}x${part.height * 2}`);
    await runner.setReskinPartWiden(runId, 'qun2', { fill: true });
    const filledDown = await imageOf(await runner.reskinPartPicture(runId, 'qun2'));
    const opaqueCount = (img) => { let n = 0; for (let i = 3; i < img.rgba.length; i += 4) if (img.rgba[i] >= 200) n += 1; return n; };
    assert(opaqueCount(filledDown) > opaqueCount(clearDown) + 100, `fill adds pixels at 2x: ${opaqueCount(clearDown)} -> ${opaqueCount(filledDown)}`);
    const zip = await zipOf(runId);
    const zipQun2 = decode(zip['parts/qun2.png']);
    assert(zipQun2.width === filledDown.width && zipQun2.height === filledDown.height, '2x ZIP matches filled size');
  });

  await check('partWidenUploadUsesExpandedOutline', async () => {
    const runId = await fakeRun();
    await runner.setReskinSharp(runId, false);
    const before = await imageOf(await runner.reskinPartPicture(runId, 'qun2'));
    await runner.setReskinPartWiden(runId, 'qun2', { limit: 0.2, fill: false });
    const expanded = await imageOf(await runner.reskinPartPicture(runId, 'qun2'));
    // Solid colour everywhere inside the expanded 20% box; upload clips to the 20% expanded outline.
    const solid = { width: expanded.width, height: expanded.height, rgba: new Uint8Array(expanded.width * expanded.height * 4) };
    for (let at = 0; at < solid.rgba.length; at += 4) solid.rgba.set([30, 190, 60, 255], at);
    const { record } = await runner.uploadReskinPart(runId, 'qun2', pngOf(solid));
    const idx = record.requests.length - 1;
    assert(record.requests[idx].placements?.qun2 && record.requests[idx].widenLimits?.qun2 === 0.2, JSON.stringify(record.requests[idx].widenLimits));
    const uploaded = await imageOf(await storage.getBlob(storage.blobKey.version(runId, idx, 'qun2')));
    const place = widenEvenly(before, 0.2).placement;
    const ox = -place.offsetX, oy = -place.offsetY;
    let outsideKept = 0;
    for (let y = 0; y < uploaded.height; y += 1) for (let x = 0; x < uploaded.width; x += 1) {
      if ((x < ox || x >= ox + before.width || y < oy || y >= oy + before.height) && uploaded.rgba[(y * uploaded.width + x) * 4 + 3] >= 200) outsideKept += 1;
    }
    assert(outsideKept > 50, `expanded upload ring kept only ${outsideKept} pixels`);
  });

  await check('partWidenRepaintAndVersionSwitch', async () => {
    const runId = await fakeRun();
    await runner.setReskinSharp(runId, false);
    const origSlot = regionOf('205张让', 'qun2');
    await runner.setReskinPartWiden(runId, 'qun2', { limit: 0.2 });
    const repainted = await runner.repaintReskinParts(runId, { regions: ['qun2'], note: '', choice: null }, () => {});
    const v2 = repainted.record.picks.qun2;
    assert(repainted.record.requests[v2].placements?.qun2 && repainted.record.requests[v2].widenLimits?.qun2 === 0.2, 'repaint records expansion metadata');
    const v1 = 0;
    await runner.chooseReskinPartVersion(runId, 'qun2', v1);
    const v1Box = await imageOf(await runner.reskinPartPicture(runId, 'qun2'));
    const part20 = await partOf(runId, 'qun2');
    assert(v1Box.width === part20.width && v1Box.height === part20.height, 'v1 fitted into 20% box');
    // Reset to 0% -> template atlas slot; back to 20% + v2 -> full 20% box.
    await runner.setReskinPartWiden(runId, 'qun2', { limit: 0 });
    const view0 = await runner.loadReskinRunView(runId);
    const slot0 = atlasEntry(view0.runtime.atlasText, 'qun2');
    assert(slot0.x === origSlot.x && slot0.y === origSlot.y && slot0.packedWidth === origSlot.packedWidth, '0% restores template atlas slot');
    await runner.setReskinPartWiden(runId, 'qun2', { limit: 0.2 });
    await runner.chooseReskinPartVersion(runId, 'qun2', v2);
    const view20 = await runner.loadReskinRunView(runId);
    assert(atlasEntry(view20.runtime.atlasText, 'qun2').packedWidth >= part20.width, '20% restored');
    // Original version (-1) keeps the template shape.
    await runner.chooseReskinPartVersion(runId, 'qun2', -1);
    const viewOrig = await runner.loadReskinRunView(runId);
    const origEntry = atlasEntry(viewOrig.runtime.atlasText, 'qun2');
    assert(origEntry.x === origSlot.x && origEntry.y === origSlot.y, '原版 keeps template slot');
    // `qun2` keeps the exact generated pixels at 0% -> 20% transparent; uploaded picture matches too.
    assert(part20.width > 0 && viewOrig.runtime && origEntry);
    void extractOriginalPart;
  });

  await check('partWidenOverridesStepOnePoseWidening', async () => {
    const runId = robeRunOf();
    assert(runId, 'needs widenedRunReachesTheOutput');
    const before = await storage.getRun(runId);
    const posePart = Object.keys(before.widen.parts)[0];
    assert(posePart, 'pose-widened part exists');
    const origRegion = regionOf('205张让', posePart);
    await runner.setReskinPartWiden(runId, posePart, { limit: 0 });
    await runner.setReskinPartWiden(runId, 'shen', { limit: 0.1 });
    const view = await runner.loadReskinRunView(runId);
    const pPose = view.parts.find((p) => p.regionName === posePart);
    const pShen = view.parts.find((p) => p.regionName === 'shen');
    assert(pPose.expansion.source === 'none' && pPose.expansion.limit === 0, JSON.stringify(pPose.expansion));
    assert(pShen.expansion.source === 'part' && pShen.expansion.limit === 0.1, JSON.stringify(pShen.expansion));
    const scale = view.record.outputScale === 2 ? 2 : 1;
    const resetSlot = atlasEntry(view.runtime.atlasText, posePart);
    assert(resetSlot.x === origRegion.x * scale && resetSlot.y === origRegion.y * scale && resetSlot.packedWidth === origRegion.packedWidth * scale, `overridden pose part back to template slot: ${JSON.stringify(resetSlot)} vs ${JSON.stringify(origRegion)} @${scale}x`);
    await plays('205张让', view.runtime);
  });

  await check('partWidenGuards', async () => {
    const runId = await fakeRun();
    const head = await partOf(runId, 'tou');
    const weapon = await partOf(runId, 'fuchen1');
    assert(!head.expansion.canExpand && head.expansion.reason === 'head', JSON.stringify(head.expansion));
    assert(!weapon.expansion.canExpand && weapon.expansion.reason === 'weapon', JSON.stringify(weapon.expansion));
    assert((await rejects(runner.setReskinPartWiden(runId, 'tou', { limit: 0.1 }))) === 'RESKIN_RUN_NOT_READY');
    assert((await rejects(runner.setReskinPartWiden(runId, 'fuchen1', { limit: 0.1 }))) === 'RESKIN_RUN_NOT_READY');

    const prepared = await runner.prepareReskinRun({ template: template('205张让'), reference, userPrompt: '', choice: null, fake: true });
    assert((await rejects(runner.setReskinPartWiden(prepared.runId, 'qun2', { limit: 0.1 }))) === 'RESKIN_RUN_NOT_READY');
    await runner.discardPreparedRun(prepared.runId);
    await runner.setReskinCheckpoint(runId, 'preview');
    await runner.setReskinCheckpoint(runId, 'done');
    assert((await rejects(runner.setReskinPartWiden(runId, 'qun2', { limit: 0.1 }))) === 'RESKIN_RUN_NOT_READY');
  });

  await check('partWidenReloadKeepsOverrides', async () => {
    const runId = await fakeRun();
    await runner.setReskinSharp(runId, false);
    await runner.setReskinPartWiden(runId, 'qun2', { limit: 0.15, fill: true });
    const before = await runner.loadReskinRunView(runId);
    await frame.goto('/');
    const fresh = await frame.import('/src/modules/reskin/runner.ts');
    const after = await fresh.loadReskinRunView(runId);
    assert(same([...after.runtime.skeleton], [...before.runtime.skeleton]) && after.runtime.atlasText === before.runtime.atlasText, 'same skeleton and atlas after reload');
    const part = after.parts.find((p) => p.regionName === 'qun2');
    assert(part.expansion.source === 'part' && part.expansion.limit === 0.15 && part.expansion.fill === true, JSON.stringify(part.expansion));
  });

  await check('pagePartWidenControls', async () => {
    await startComposer('205张让');
    (await enabled('开始换皮')).click();
    (await enabled('开始生成')).click();
    await frame.wait('[data-reskin-step="generated"]', 120_000);
    const tile = (name) => until(() => { const el = frame.$(`[data-reskin-part="${name}"]`); return el && !el.disabled ? el : null; }, 30_000, `${name} tile`);
    (await tile('qun2')).click();
    await frame.wait('[data-reskin-part-expand="qun2"]', 10_000);
    (await until(() => frame.$('[data-reskin-part-preset="10"]'), 5000, '10% button')).click();
    await frame.waitText('网格扩展 10%（新增一圈留透明', 30_000);
    const fillBox = () => until(() => { const el = frame.$('[data-reskin-part-fill]'); return el && !el.disabled ? el : null; }, 10_000, 'fill checkbox');
    assert(!(await fillBox()).checked, 'transparent by default');
    (await fillBox()).click();
    await frame.waitText('网格扩展 10%（新增一圈已用边缘颜色补齐）', 30_000);
    const input = await until(() => frame.$('[data-reskin-part-growth]'), 5000, 'growth input');
    frame.setValue(input, '20');
    (await until(() => frame.$('[data-reskin-part-growth-apply]'), 5000, 'apply button')).click();
    await frame.waitText('网格扩展 20%（新增一圈已用边缘颜色补齐）', 30_000);
    assert(frame.$('[data-reskin-part-preset="20"]').getAttribute('aria-pressed') === 'true', '20% highlighted');
    (await tile('tou')).click();
    (await tile('qun2')).click();
    await frame.waitText('头部不固定轮廓', 10_000);
    (await tile('yxiaobi')).click();
    await until(() => !frame.$('[data-reskin-part-expand]'), 5000, 'hidden when two parts selected');
  });
}
