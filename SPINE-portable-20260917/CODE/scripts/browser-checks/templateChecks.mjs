// Browser checks for the template library: cards, preview, upload, change, delete — and that a template somebody
// uploaded goes through a whole reskin. Called by reskinChecks.mjs; the library behind it is the real one, in a
// temporary folder of the test server.

/** Deletes what an earlier round left in the test server's library: several checks count the cards. */
export async function clearTemplateLibrary() {
  const { templates } = await (await fetch('/template-library/catalog.json')).json();
  for (const left of templates) await fetch('/api/template-library/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ templateId: left.templateId, expectedUpdatedAt: left.custom.updatedAt }) });
}

export async function runTemplateChecks({ check, frame, runner, storage, template, templateFile, referencePng, unzipSync, assert, until, sleep }) {
  const library = async () => (await fetch('/template-library/catalog.json')).json();
  const cards = () => frame.$$('[data-reskin-template-card]').map((card) => card.dataset.templateId);
  const card = (id) => frame.$(`[data-reskin-template-card][data-template-id="${id}"]`);
  const open = async () => { await frame.goto('/?reskinFake=1'); await frame.wait('[data-reskin-template-card]'); };
  const playing = () => frame.wait('.rs-window [data-template-player="ready"]', 60_000);
  const picture = () => frame.$('.rs-window .tl-player-stage canvas').toDataURL();
  // A hidden browser pane draws a few frames a second and leaves lazy pictures for later.
  const moves = async (what) => { const before = picture(); await until(() => picture() !== before, 40_000, what); };
  const pictureOf = async (id) => { const image = card(id).querySelector('img'); image.loading = 'eager'; await until(() => image.complete && image.naturalWidth > 0 && !image.hidden, 20_000, `the picture of ${id}`); };
  const kindOf = (name) => frame.$(`[data-reskin-kind-part="${name}"]`)?.closest('[data-reskin-kind]')?.dataset.reskinKind;
  const enabledIn = (selector) => until(() => { const button = frame.$(selector); return button && !button.disabled ? button : null; }, 30_000, `${selector} enabled`);
  const uploadSelector = '[data-reskin-template-files]';
  const setFiles = (files) => {
    const input = frame.$(uploadSelector), data = new frame.win.DataTransfer();
    for (const [name, bytes] of files) data.items.add(new frame.win.File([bytes], name));
    input.files = data.files; input.dispatchEvent(new frame.win.Event('change', { bubbles: true }));
  };
  const heroFiles = async () => [['hero.skel', await templateFile('205张让', 'export/enemy_0205.skel.bytes')], ['hero.atlas', await templateFile('205张让', 'export/enemy_0205.atlas.txt')], ['enemy_0205.png', await templateFile('205张让', 'export/enemy_0205.png')]];
  /** From ① to ④ with the offline painter; returns the new run. */
  const reskin = async (id) => {
    const before = new Set((await storage.listRuns()).map((run) => run.runId));
    card(id).click(); frame.setFile('[data-reskin-reference-input]', referencePng);
    (await until(() => frame.buttons('开始换皮').find((button) => !button.disabled), 10_000, '开始换皮')).click();
    await frame.wait('[data-reskin-step="sheets"]'); (await until(() => frame.buttons('开始生成').find((button) => !button.disabled), 10_000, '开始生成')).click();
    await frame.wait('[data-reskin-step="generated"]', 180_000); (await until(() => frame.buttons('满意，下一步').find((button) => !button.disabled), 20_000, '满意，下一步')).click();
    await frame.wait('[data-reskin-step="preview"]', 60_000); (await until(() => frame.buttons('满意，完成').find((button) => !button.disabled), 20_000, '满意，完成')).click();
    await frame.wait('[data-reskin-step="done"]', 60_000);
    return (await storage.listRuns()).find((run) => !before.has(run.runId));
  };
  // What the browser sends the window for Escape, wherever the focus is.
  const escape = () => frame.$('.rs-window').dispatchEvent(new frame.win.Event('cancel', { cancelable: true }));
  let heroId = '', heroRun = null;

  await check('templateCardsShowPicturesAndSearch', async () => {
    await open();
    assert(cards().length === 17, `${cards().length} cards`);
    await pictureOf('6028吕布');
    frame.setValue(frame.byLabel('搜索模板'), '魔神');
    await until(() => cards().length === 4, 20_000, 'four 魔神');
    frame.setValue(frame.byLabel('搜索模板'), '6025');
    await until(() => cards().join() === '6025关羽', 20_000, 'found by number');
    frame.setValue(frame.byLabel('搜索模板'), '没有这个');
    await frame.waitText('没有找到这个模板', 30_000);
    frame.setValue(frame.byLabel('搜索模板'), '');
    await until(() => cards().length === 17, 20_000, 'all again');
  });

  await check('previewPlaysAndCanBeTaken', async () => {
    await open();
    card('205张让').click();
    frame.$('[data-reskin-preview-template="6020貂蝉"]').click();
    await playing();
    await moves('the idle animation to move by itself');
    frame.setValue(frame.byLabel('预览动作'), 'attack1');
    await until(() => frame.$('.rs-window select[aria-label="模板动作"]').value === 'attack1', 20_000, 'the player to follow');
    await sleep(200); await moves('the chosen animation to move');
    (await frame.waitButton('暂停')).click(); await sleep(200);
    const still = picture(); await sleep(400); assert(picture() === still, 'paused');
    const { classifyParts } = await import('/src/modules/reskin/core/classify.ts'), redrawn = classifyParts(template('6020貂蝉')).filter((part) => part.lane === 'character' || part.lane === 'weapon').length;
    await frame.waitText(`会重画 ${redrawn} 个部件`); await frame.waitText('武器会照角色图换形', 30_000);
    assert(!frame.buttons('修改').length && !frame.buttons('删除').length, 'shipped templates cannot be changed');
    assert(card('205张让').getAttribute('aria-pressed') === 'true', 'looking does not choose');
    (await frame.waitButton('用这个模板')).click();
    await frame.gone('.rs-window'); assert(card('6020貂蝉').getAttribute('aria-pressed') === 'true', 'taken');
  });

  // The camera used to follow the outline of every single frame: a swinging arm pushed the whole character aside.
  await check('previewHoldsTheCharacterStill', async () => {
    await open();
    frame.$('[data-reskin-preview-template="501魔神诸葛亮"]').click();
    await playing();
    const zhuge = template('501魔神诸葛亮'), runtime = zhuge.runtimeSets[0];
    const repository = await frame.import('/src/modules/template-index/staticTemplateRepository.ts'), probe = await repository.loadTemplateRuntime(zhuge, runtime.runtimeSetId);
    const prototype = probe.createSpine().constructor.prototype, render = prototype.render, seen = [];
    // What really reaches the screen: where the character stands, how large, and the box it fills, at every drawn frame.
    prototype.render = function (renderer) {
      render.call(this, renderer);
      const track = this.state.tracks[0], { x, y, width, height } = this.getBounds();
      seen.push({ animation: track.animation.name, time: track.trackTime, place: [this.position.x, this.position.y, this.scale.x].join(), inside: x > -2 && y > -2 && x + width < renderer.screen.width + 2 && y + height < renderer.screen.height + 2 });
    };
    try {
      for (const name of ['idle', 'attack', 'die']) {
        if (name !== 'idle') frame.setValue(frame.byLabel('预览动作'), name);
        const length = runtime.animations.find((entry) => entry.name === name).durationMicros / 1e6, shown = () => seen.filter((entry) => entry.animation === name);
        await until(() => { const times = shown().map((entry) => entry.time); return times.length > 12 && Math.max(...times) - Math.min(...times) > length * .7; }, 90_000, `${name} to play through`);
        const places = new Set(shown().map((entry) => entry.place)), cut = shown().find((entry) => !entry.inside);
        assert(places.size === 1, `${name}: the character was put in ${places.size} places over ${shown().length} frames`);
        assert(!cut, `${name}: cut off at ${cut?.time} s`);
      }
    } finally { prototype.render = render; probe.dispose(); }
  });

  await check('uploadSaysWhatIsWrong', async () => {
    await open();
    (await enabledIn('[data-reskin-upload-template]')).click(); await frame.wait(uploadSelector);
    const [skel, atlas, page] = await heroFiles();
    setFiles([skel, atlas]); await frame.waitText('没找到贴图 enemy_0205.png', 30_000);
    setFiles([['照片.png', page[1]]]); await frame.waitText('没找到骨骼文件', 30_000);
    setFiles([['hero.json', new TextEncoder().encode('{"skeleton":{}}')], atlas, page]); await frame.waitText('这是 JSON 格式的骨骼', 30_000);
    assert((await library()).templates.length === 0, 'nothing saved');
    escape(); await frame.gone('.rs-window');
  });

  await check('uploadedTemplateIsCheckedNamedAndSaved', async () => {
    await open();
    (await enabledIn('[data-reskin-upload-template]')).click(); await frame.wait(uploadSelector);
    // Dropped with other files around them, as out of a project folder.
    const transfer = new frame.win.DataTransfer();
    for (const [name, bytes] of [...await heroFiles(), ['Thumbs.db', new Uint8Array(9)], ['tou.png', new Uint8Array(9)]]) transfer.items.add(new frame.win.File([bytes], name));
    frame.$('[data-reskin-upload-drop]').dispatchEvent(new frame.win.DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    await frame.wait('[data-reskin-template-review]', 60_000); await playing(); await moves('the uploaded template to move');
    assert(frame.byLabel('待机动作').value === 'idle', 'idle guessed');
    assert(kindOf('tou') === 'head' && kindOf('fuchen1') === 'weapon' && kindOf('niao/houchibang_1') === 'effect' && kindOf('yshou') === 'limb' && kindOf('qun2') === 'body', 'kinds guessed');
    assert(frame.$('[data-reskin-save-template]').disabled, 'a name is needed first');
    // A sword glow taken for a weapon: with two weapons none can change its shape.
    await frame.waitText('武器由几块拼成', 30_000); assert(kindOf('jian') === 'weapon', 'the wrong guess');
    // Another idle animation of the same length: the preview goes on playing.
    frame.setValue(frame.byLabel('待机动作'), 'stun'); await until(() => frame.byLabel('预览动作').value === 'stun', 20_000, 'the preview to show it');
    await sleep(400); await moves('the other idle animation to move'); frame.setValue(frame.byLabel('待机动作'), 'idle');
    // A file box closed without a choice is not an Escape for the window.
    frame.byLabel('模板名字').dispatchEvent(new frame.win.Event('cancel', { bubbles: true })); await sleep(100); assert(!frame.$('[data-reskin-leave]'), 'not asked to leave');
    frame.$('[data-reskin-kind-part="jian"]').click();
    (await frame.wait('[data-reskin-give="effect"]')).click();
    await until(() => kindOf('jian') === 'effect', 20_000, 'moved to 特效'); await frame.waitText('武器会照角色图换形', 30_000);
    assert(!frame.$('[data-reskin-give]'), 'the choice is cleared'); assert(frame.doc.activeElement?.dataset.reskinKindPart === 'jian', 'the keyboard goes on from the moved part');
    // Earrings taken for clothes: both at once.
    for (const name of ['fa2', 'fa21']) frame.$(`[data-reskin-kind-part="${name}"]`).click();
    await frame.waitText('把选中的 2 个改成', 30_000); frame.$('[data-reskin-give="ornament"]').click(); await until(() => kindOf('fa2') === 'ornament' && kindOf('fa21') === 'ornament', 20_000, 'both moved to 挂饰');
    frame.setValue(frame.byLabel('模板名字'), '张让'); frame.setValue(frame.byLabel('模板编号'), '205');
    (await enabledIn('[data-reskin-save-template]')).click(); await frame.waitText('已经有同名同编号的模板了', 30_000);
    frame.setValue(frame.byLabel('模板名字'), '赵云'); frame.setValue(frame.byLabel('模板编号'), '301');
    (await enabledIn('[data-reskin-save-template]')).click(); await frame.gone('.rs-window', 60_000);
    const { templates } = await library(); assert(templates.length === 1 && templates[0].custom.kinds.jian === 'effect', 'saved as corrected');
    heroId = templates[0].templateId;
    await until(() => cards()[0] === heroId && card(heroId).getAttribute('aria-pressed') === 'true', 20_000, 'the new template first and taken');
    await pictureOf(heroId);
    await frame.waitText('「赵云」已经保存', 30_000); await frame.waitText('赵云：先给你看部件版，确认了才发送 2 次生图请求', 30_000);
  });

  await check('uploadedTemplateGoesThroughAReskin', async () => {
    assert(heroId, 'needs uploadedTemplateIsCheckedNamedAndSaved');
    heroRun = await reskin(heroId);
    assert(heroRun.templateId === heroId && heroRun.templateName === '赵云', JSON.stringify([heroRun.templateId, heroRun.templateName]));
    assert(frame.$('[data-reskin-recent] strong').textContent === '赵云', 'named in the list');
    const zip = unzipSync(new Uint8Array(await (await runner.exportReskinRunZip(heroRun.runId)).arrayBuffer()));
    for (const name of ['hero.skel', 'hero.atlas', 'enemy_0205.png', 'manifest.json']) assert(zip[name], `${name} in the download: ${Object.keys(zip).slice(0, 6)}`);
    // The same parts are redrawn as on the shipped template the files came from.
    const shipped = await runner.prepareReskinRun({ template: template('205张让'), reference: new Blob([referencePng], { type: 'image/png' }), userPrompt: '', choice: null, fake: true });
    const layout = (run) => JSON.stringify(run.requests.filter((r) => r.kind === 'sheet').map((r) => r.plan.slots));
    assert(layout(shipped) === layout(heroRun), 'the parts sheet is laid out alike');
    await runner.deleteReskinRun(shipped.runId);
  });

  await check('uploadedTemplateWithDesignAndPose', async () => {
    assert(heroId, 'needs uploadedTemplateIsCheckedNamedAndSaved');
    const hero = (await library()).templates.find((entry) => entry.templateId === heroId), input = { reference: new Blob([referencePng], { type: 'image/png' }), userPrompt: '', choice: null, fake: true, design: true };
    const drawn = [];
    for (const owner of [hero, template('205张让')]) {
      const { runId } = await runner.prepareReskinRun({ ...input, template: owner });
      await runner.generateDesign(runId, null, () => {}); await runner.acceptDesign(runId); await runner.drawPose(runId, '', null, () => {}); await runner.acceptPose(runId);
      drawn.push(await storage.getRun(runId)); await runner.deleteReskinRun(runId);
    }
    assert(drawn[0].checkpoint === 'sheets' && drawn[0].widen.reason === 'ok' && drawn[0].widen.heads.join() === 'tou', JSON.stringify(drawn[0].widen).slice(0, 200));
    assert(JSON.stringify(Object.keys(drawn[0].widen.parts).sort()) === JSON.stringify(Object.keys(drawn[1].widen.parts).sort()), `${Object.keys(drawn[0].widen.parts)} / ${Object.keys(drawn[1].widen.parts)}`);
  });

  await check('changedKindsLeaveOldRunsAlone', async () => {
    assert(heroRun, 'needs uploadedTemplateGoesThroughAReskin');
    await open();
    frame.$(`[data-reskin-preview-template="${heroId}"]`).click(); (await frame.waitButton('修改')).click();
    await frame.wait('[data-reskin-template-review]'); assert(frame.$('[data-reskin-save-template]').disabled, 'nothing to save yet');
    frame.$('[data-reskin-kind-part="qun2"]').click(); (await frame.wait('[data-reskin-give="effect"]')).click();
    // Escape does not lose the change without asking.
    await until(() => kindOf('qun2') === 'effect', 20_000, 'qun2 moved to 特效');
    escape(); await frame.waitText('改动还没保存', 30_000);
    // The browser shuts a window by itself on a second Escape: it is there again, with the change in it.
    frame.$('.rs-window').close(); await until(() => frame.$('.rs-window')?.open, 20_000, 'the window to stay'); await sleep(200);
    assert(frame.$('.rs-window').open && kindOf('qun2') === 'effect', 'still open with the change');
    (await frame.waitButton('继续编辑')).click();
    (await enabledIn('[data-reskin-save-template]')).click(); await frame.gone('.rs-window', 60_000);
    const now = (await library()).templates[0]; assert(now.version !== heroRun.templateVersion && now.custom.kinds.qun2 === 'effect', 'a new version');
    const view = await runner.loadReskinRunView(heroRun.runId);
    assert(!view.readOnly && view.template.version === heroRun.templateVersion && view.parts.some((part) => part.regionName === 'qun2'), 'the old run has its own version');
    const fresh = await runner.prepareReskinRun({ template: now, reference: new Blob([referencePng], { type: 'image/png' }), userPrompt: '', choice: null, fake: true });
    assert(!fresh.requests.some((r) => r.plan.slots.some((slot) => slot.regionName === 'qun2')), 'a new run follows the change');
    await runner.deleteReskinRun(fresh.runId);
    // 再来一次 is done with the template as it was put right, not with the mistake again.
    frame.within('[data-reskin-recent] button', '赵云').click(); await frame.wait('[data-reskin-step="done"]', 60_000);
    const before = new Set((await storage.listRuns()).map((run) => run.runId));
    (await frame.waitButton(/^再来一次/u)).click(); await frame.wait('[data-reskin-step="sheets"]', 60_000);
    const again = (await storage.listRuns()).find((run) => !before.has(run.runId)); assert(again.templateVersion === now.version, '再来一次 uses the present version');
    await runner.deleteReskinRun(again.runId);
  });

  await check('somebodyElseChangedIt', async () => {
    assert(heroId, 'needs uploadedTemplateIsCheckedNamedAndSaved');
    await open();
    const seen = (await library()).templates[0], { name, code, kinds, idleAnimation, faces } = seen.custom;
    const change = (body) => fetch('/api/template-library/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ templateId: heroId, name, code, kinds, idleAnimation, faces, expectedUpdatedAt: seen.custom.updatedAt, ...body }) });
    assert((await change({ name: '赵子龙' })).ok, 'the colleague saves first');
    const openEdit = async () => { frame.$(`[data-reskin-preview-template="${heroId}"]`).click(); (await frame.waitButton('修改')).click(); await frame.wait('[data-reskin-template-review]'); };
    await openEdit(); frame.setValue(frame.byLabel('模板编号'), '302'); (await enabledIn('[data-reskin-save-template]')).click();
    await frame.waitText('这套模板刚被别人改过', 20_000); escape(); (await frame.wait('[data-reskin-leave]')).click(); await frame.gone('.rs-window');
    // Opened again, it is what the colleague made of it, and can be changed.
    await until(() => card(heroId).textContent.includes('赵子龙'), 20_000, 'the new name');
    await openEdit(); assert(frame.byLabel('模板名字').value === '赵子龙', 'opened as it is now');
    frame.setValue(frame.byLabel('模板名字'), '赵云'); (await enabledIn('[data-reskin-save-template]')).click(); await frame.gone('.rs-window', 30_000);
  });

  await check('windowsFitLowScreens', async () => {
    assert(heroId, 'needs uploadedTemplateIsCheckedNamedAndSaved');
    const size = [frame.el.style.width, frame.el.style.height];
    try {
      for (const [width, height] of [[1280, 600], [1280, 720], [1536, 730]]) {
        frame.el.style.width = `${width}px`; frame.el.style.height = `${height}px`; await open();
        const reachable = (label) => { const element = frame.byLabel(label); element.scrollIntoView({ block: 'center' }); const box = element.getBoundingClientRect(), hit = frame.doc.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2); return Boolean(hit) && (hit === element || element.contains(hit)); };
        frame.$(`[data-reskin-preview-template="${heroId}"]`).click(); await playing(); assert(reachable('预览动作'), `${width}×${height}: 动作 of the preview`);
        (await frame.waitButton('修改')).click(); await frame.wait('[data-reskin-template-review]'); await playing();
        frame.$('[data-reskin-kind-part="tou"]').click(); await frame.wait('[data-reskin-give]');
        for (const label of ['预览动作', '待机动作', '模板名字']) assert(reachable(label), `${width}×${height}: ${label}`);
      }
    } finally { [frame.el.style.width, frame.el.style.height] = size; }
  });

  await check('deletedTemplateKeepsItsRunsAndComesBack', async () => {
    assert(heroRun, 'needs uploadedTemplateGoesThroughAReskin');
    await open();
    frame.$(`[data-reskin-preview-template="${heroId}"]`).click(); (await frame.waitButton('删除')).click();
    await frame.waitText('全组都会看不到它', 30_000); assert((await library()).templates.length === 1, 'asked first');
    frame.$('[data-reskin-confirm-delete]').click(); await frame.gone('.rs-window', 20_000);
    await until(() => !card(heroId), 20_000, 'the card to go');
    // Its run opens, plays, can be changed and downloaded.
    frame.within('[data-reskin-recent] button', '赵云').click();
    await frame.wait('[data-reskin-step="done"]', 30_000); await until(() => frame.$$('[data-reskin-result] [data-template-player="ready"]').length === 2, 60_000, 'both players');
    assert((await runner.exportReskinRunZip(heroRun.runId)).size > 1000, 'download');
    (await frame.waitButton('继续修改')).click(); await frame.wait('[data-reskin-step="preview"] [data-reskin-part="tou"]', 30_000);
    frame.$('[data-reskin-deleted] summary').click(); (await frame.waitButton('恢复 赵云')).click();
    await until(() => card(heroId), 10_000, 'the card to come back');
  });

  await check('leavingAnUploadAsksAndCleansUp', async () => {
    await open();
    (await enabledIn('[data-reskin-upload-template]')).click(); await frame.wait(uploadSelector); setFiles(await heroFiles());
    const id = (await frame.wait('[data-reskin-template-review]', 60_000)).dataset.reskinTemplateReview, asset = `/template-assets/${id}/draft/export/hero.skel`;
    assert((await fetch(asset)).ok, 'the draft is there');
    frame.byLabel('关闭').click(); await frame.waitText('还没保存，关掉后要重新上传', 30_000);
    frame.$('[data-reskin-leave]').click(); await frame.gone('.rs-window');
    await until(async () => !(await fetch(asset)).ok, 20_000, 'the draft to be cleared'); assert((await library()).templates.length === 1, 'nothing saved');
  });

  await check('workbenchFromBeforeTheLibrary', async () => {
    await fetch('/reskin-smoke/without-library?on=1');
    try {
      await open();
      assert(cards().length === 17 && !card(heroId), 'the shipped templates are there');
      (await enabledIn('[data-reskin-upload-template]')).click(); await frame.waitText('工作台还是旧版本', 30_000);
      assert(!frame.$('.rs-window'), 'no window that cannot work');
    } finally { await fetch('/reskin-smoke/without-library?on=0'); }
    // Looked at again after the restart, the uploaded ones are there without a reload.
    frame.win.dispatchEvent(new frame.win.Event('focus')); await until(() => card(heroId), 20_000, 'the uploaded template');
  });
}
