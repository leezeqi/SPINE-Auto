#!/usr/bin/env node
// The team's template library, from the uploaded files to the served template: what is refused and why, what is
// kept, and that nobody's change or deletion takes a template away from a run that uses it.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { classifyParts, isTemplateReskinReady } from '../src/modules/reskin/core/classify.ts';
import { partKindsOf } from '../src/modules/reskin/core/partKinds.ts';
import { RESKIN_PRESETS } from '../src/modules/reskin/core/presets.generated.ts';
import { unpremultiply } from '../src/modules/reskin/core/image.ts';
import { readSkel, writeSkel } from '../src/modules/reskin/skel/codec.ts';
import { decodeStrictRgbaPng, encodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { createTemplateLibraryHost } from './host-modules/templateLibraryHost.mjs';
import { codeRoot, loadDistTemplate, runTests, templateAssetRoot } from './reskin-test-lib.mjs';

const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rskt-'));
const builtinCatalogFile = path.join(templateAssetRoot, 'catalog.json');
let clock = Date.parse('2026-12-02T08:00:00.000Z');
const logged = [];
const libraryAt = (name) => { const root = path.join(workRoot, name); return { root, ...createTemplateLibraryHost({ root, builtinCatalogFile, now: () => new Date(clock), log: (entry) => logged.push(entry) }) }; };
const post = (library, action, body) => library.dispatch({ method: 'POST', pathname: `/api/template-library/${action}`, body });
const base64 = (bytes) => Buffer.from(bytes).toString('base64');
const exported = (id) => {
  const { template, runtime, readBytes } = loadDistTemplate(id);
  return { template, skel: readBytes(runtime.skeletonPath), atlas: Buffer.from(readBytes(runtime.atlasPath)).toString('utf8'), page: readBytes(runtime.pages[0].relativePath), pageName: runtime.pages[0].pageName };
};
const zhang = exported('222短刀兵');
const upload = (files) => ({ files: files.map(([name, bytes]) => ({ path: name, base64: base64(bytes) })) });
const good = (source = zhang, changes = {}) => upload([['hero.skel', changes.skel ?? source.skel], ['hero.atlas', changes.atlas ?? source.atlas], [changes.pageName ?? source.pageName, changes.page ?? source.page]]);
const ok = (reply) => { assert.equal(reply.status, 200, JSON.stringify(reply.body)); return reply.body.result; };
const refused = async (library, body, code, detail) => {
  const reply = await post(library, 'drafts', body);
  assert.equal(reply.body.error?.code, code, JSON.stringify(reply.body)); assert.ok(reply.status >= 400 && reply.status < 500);
  if (detail) assert.match(reply.body.error.detail, detail);
};
const rules = (draft, changes = {}) => ({ templateId: draft.templateId, name: '新兵', code: '301', kinds: draft.custom.kinds, idleAnimation: draft.custom.idleAnimation, faces: 'right', ...changes });
const addTemplate = async (library, changes = {}) => ok(await post(library, 'save', rules(ok(await post(library, 'drafts', good())), changes)));
const catalogOf = (library) => library.serve('/template-library/catalog.json').json;
const sha = (bytes) => `sha256-${createHash('sha256').update(bytes).digest('hex')}`;

await runTests({
  async anUploadIsCheckedAndDescribed() {
    for (const id of ['222短刀兵', '6028吕布']) {
      const library = libraryAt(`describe-${id}`), source = exported(id), draft = ok(await post(library, 'drafts', good(source)));
      const [made, shipped] = [draft.runtimeSets[0], source.template.runtimeSets[0]];
      const plain = (parts) => parts.map(({ regionName, region, attachmentUses }) => ({ regionName, region, uses: attachmentUses.map(({ attachmentUseId, ...use }) => use).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) }));
      assert.deepEqual(plain(made.parts), plain(shipped.parts), id);
      assert.deepEqual(made.animations, shipped.animations, id);
      assert.deepEqual([draft.version, draft.custom.idleAnimation, draft.custom.faces], ['draft', 'idle', 'right']);
      assert.ok(Object.values(draft.custom.kinds).includes('weapon') && Object.values(draft.custom.kinds).includes('head'), id);
      // The files keep their own names and bytes, and are served as described.
      assert.deepEqual(draft.files.map((file) => file.relativePath).sort(), ['export/hero.atlas', 'export/hero.skel', `export/${source.pageName}`].sort());
      for (const file of draft.files) {
        const served = library.serve(file.url.split('/').map(decodeURIComponent).map(encodeURIComponent).join('/'));
        assert.equal(served.status, 200, file.url); assert.equal(sha(served.bytes), file.sha256); assert.equal(served.bytes.length, file.byteLength); assert.equal(served.immutable, false);
      }
      assert.equal(sha(library.serve(`/template-assets/${draft.templateId}/draft/export/hero.skel`).bytes), sha(source.skel));
      assert.equal(catalogOf(library).templates.length, 0, 'a draft is nobody else\'s business');
    }
  },
  async aWholeFolderCanBeDropped() {
    const library = libraryAt('folder'), other = Buffer.from('not the page');
    const draft = ok(await post(library, 'drafts', upload([['兵/export/hero.skel.bytes', zhang.skel], ['兵/export/hero.atlas.txt', zhang.atlas], [`兵/export/${zhang.pageName}`, zhang.page], [`兵/images/${zhang.pageName}`, other]])));
    assert.deepEqual(draft.files.map((file) => file.relativePath).sort(), ['export/hero.atlas.txt', 'export/hero.skel.bytes', `export/${zhang.pageName}`].sort());
  },
  async windowsLineEndsAreFine() {
    const library = libraryAt('line-ends');
    const draft = ok(await post(library, 'drafts', good(zhang, { atlas: `\uFEFF${zhang.atlas.replaceAll('\n', '\r\n')}` })));
    assert.equal(Buffer.from(library.serve(`/template-assets/${draft.templateId}/draft/export/hero.atlas`).bytes).toString('utf8'), zhang.atlas);
  },
  async compressedPicturesAreWrittenOutPlain() {
    const library = libraryAt('palette'), script = 'import sys,io\nfrom PIL import Image\no=io.BytesIO();Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGBA").quantize(256).save(o,"PNG");sys.stdout.buffer.write(o.getvalue())';
    const made = spawnSync(path.join(codeRoot, '.toolchain', 'python', 'python.exe'), ['-c', script], { input: Buffer.from(zhang.page), maxBuffer: 1 << 28 });
    assert.equal(made.status, 0, made.stderr?.toString()); assert.equal(made.stdout[25], 3, 'a palette picture');
    const draft = ok(await post(library, 'drafts', good(zhang, { page: made.stdout }))), page = draft.files.find((file) => file.kind === 'texture');
    assert.equal(library.serve(page.url).bytes[25], 6, 'plain RGBA'); assert.equal(sha(library.serve(page.url).bytes), page.sha256);
  },
  async thePageIsStoredAsTheBrowserReadsIt() {
    // The browser's decoder refuses some harmless extras (a camera's eXIf), so they are left out.
    const library = libraryAt('chunks'), chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
    const page = Buffer.from(zhang.page), withExtras = Buffer.concat([page.subarray(0, 33), chunk('eXIf', Buffer.from('MM\0*\0\0\0\x08\0\0')), chunk('tEXt', Buffer.from('Software\0Spine')), page.subarray(33)]);
    const draft = ok(await post(library, 'drafts', good(zhang, { page: withExtras }))), stored = library.serve(draft.files.find((file) => file.kind === 'texture').url).bytes, types = [];
    for (let at = 8; at < stored.length; at += stored.readUInt32BE(at) + 12) types.push(stored.toString('latin1', at + 4, at + 8));
    assert.deepEqual([...new Set(types)], ['IHDR', 'IDAT', 'IEND']);
    assert.deepEqual(decodeStrictRgbaPng(new Uint8Array(stored), { alphaMode: 'associated' }).rgba, decodeStrictRgbaPng(zhang.page, { alphaMode: 'associated' }).rgba);
  },
  async aPageTooLargeForTheBrowserIsRefused() {
    // It would be saved and shown, and every reskin on it would fail.
    const library = libraryAt('large'), header = Buffer.from(zhang.page), size = (width, height) => { const made = Buffer.from(header); made.writeUInt32BE(width, 16); made.writeUInt32BE(height, 20); return { page: made, atlas: zhang.atlas.replace(/^size: .*$/mu, `size: ${width},${height}`) }; };
    await refused(library, good(zhang, size(4096, 4096)), 'TEMPLATE_PAGE_TOO_LARGE', /4096×4096/u);
    await refused(library, good(zhang, size(100_000, 2)), 'TEMPLATE_PAGE_UNREADABLE');
  },
  aPictureThatUnpacksToGigabytesIsStopped() {
    const bomb = Buffer.concat([Buffer.from(zhang.page).subarray(0, 8)]), chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
    const ihdr = Buffer.from([0, 0, 0, 16, 0, 0, 0, 16, 8, 6, 0, 0, 0]), png = Buffer.concat([bomb, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc(300 * 1024 * 1024))), chunk('IEND', Buffer.alloc(0))]), before = process.memoryUsage().arrayBuffers;
    assert.throws(() => decodeStrictRgbaPng(new Uint8Array(png), { alphaMode: 'straight' }), (error) => error.code === 'png-inflate-failed');
    assert.ok(process.memoryUsage().arrayBuffers - before < 64 * 1024 * 1024, 'it was not unpacked first');
  },
  async partsSharingAPictureAreOfOneKind() {
    const library = libraryAt('shared'), draft = ok(await post(library, 'drafts', good(exported('500魔神张飞')))), { kinds } = draft.custom;
    assert.equal(kinds['tx2/lizi0024'], kinds['tx2/lizi0025']);
    const reply = await post(library, 'save', rules(draft, { kinds: { ...kinds, 'tx2/lizi0024': 'body' } }));
    assert.deepEqual([reply.status, reply.body.error?.code, reply.body.error?.detail], [400, 'TEMPLATE_KINDS_SHARED', 'tx2/lizi0024、tx2/lizi0025']);
    ok(await post(library, 'save', rules(draft, { kinds: { ...kinds, 'tx2/lizi0024': 'body', 'tx2/lizi0025': 'limb' } })));
  },
  async aFolderHeldOpenLosesNothing() {
    // A virus scanner or a viewer has a file open: Windows will not move the folder.
    const library = libraryAt('held'), draft = ok(await post(library, 'drafts', good())), place = path.join(library.root, '_上传中', draft.templateId);
    const hold = (folder) => { const child = spawn('powershell.exe', ['-NoProfile', '-Command', "$f=[IO.File]::Open($env:HELD,'Open','Read','Read'); 'held'; Start-Sleep 60"], { env: { ...process.env, HELD: path.join(folder, 'files', 'export', 'hero.skel') }, stdio: ['ignore', 'pipe', 'ignore'] }); return new Promise((resolve) => child.stdout.once('data', () => resolve(() => new Promise((done) => { child.once('close', done); child.kill(); })))); };
    let release = await hold(place);
    const failed = await post(library, 'save', rules(draft));
    assert.deepEqual([failed.status, failed.body.error.code], [503, 'TEMPLATE_FOLDER_BUSY']); assert.equal(catalogOf(library).templates.length, 0);
    await release();
    const template = ok(await post(library, 'save', rules(draft)));
    assert.equal(catalogOf(library).templates.length, 1); assert.deepEqual(fs.readdirSync(path.join(library.root, template.templateId)).sort(), ['files', 'template.json', 'thumbs', 'versions']);
    // Two saving one name while the first folder is stuck: still only one gets it.
    const drafts = [ok(await post(library, 'drafts', good())), ok(await post(library, 'drafts', good()))];
    release = await hold(path.join(library.root, '_上传中', drafts[0].templateId));
    const both = Promise.all(drafts.map((entry) => post(library, 'save', rules(entry, { name: '同名' })))); setTimeout(() => void release(), 800);
    assert.deepEqual((await both).map((reply) => reply.status).sort(), [200, 409]);
    // A forgotten draft that cannot be cleared is nobody's problem.
    const old = ok(await post(library, 'drafts', good())), oldPlace = path.join(library.root, '_上传中', old.templateId), longAgo = new Date(clock - 25 * 60 * 60 * 1000);
    release = await hold(oldPlace); fs.utimesSync(oldPlace, longAgo, longAgo);
    ok(await post(library, 'drafts', good())); await release();
  },
  async whatCannotBeUsedIsRefusedWithAReason() {
    const library = libraryAt('refused'), { skel, atlas, page, pageName } = zhang;
    await refused(library, { files: [] }, 'TEMPLATE_SKELETON_MISSING');
    await refused(library, upload([['a.atlas', atlas], [pageName, page]]), 'TEMPLATE_SKELETON_MISSING');
    await refused(library, upload([['a.json', '{"skeleton":{}}'], ['a.atlas', atlas], [pageName, page]]), 'TEMPLATE_SKELETON_JSON');
    await refused(library, upload([['a.skel', skel], ['b/b.skel', skel], ['a.atlas', atlas], [pageName, page]]), 'TEMPLATE_SKELETON_MANY', /b\.skel/u);
    await refused(library, upload([['a.skel', skel], [pageName, page]]), 'TEMPLATE_ATLAS_MISSING');
    await refused(library, upload([['a.skel', skel], ['a.atlas', atlas], ['b.atlas', atlas], [pageName, page]]), 'TEMPLATE_ATLAS_MANY');
    await refused(library, upload([['a.skel', skel], ['a.atlas', atlas]]), 'TEMPLATE_PAGE_MISSING', new RegExp(pageName.replace('.', '\\.'), 'u'));
    await refused(library, good(zhang, { page: Buffer.from('no picture') }), 'TEMPLATE_PAGE_UNREADABLE');
    await refused(library, good(zhang, { atlas: 'hello' }), 'TEMPLATE_ATLAS_UNREADABLE');
    await refused(library, good(zhang, { atlas: `${atlas}\nsecond.png\nsize: 8,8\nformat: RGBA8888\nfilter: Linear,Linear\nrepeat: none\n` }), 'TEMPLATE_PAGES_MANY', /2/u);
    await refused(library, good(zhang, { atlas: atlas.replace(/^size: .*$/mu, 'size: 100,100') }), 'TEMPLATE_PAGE_SIZE');
    await refused(library, good(zhang, { atlas: atlas.replace(pageName, '../../evil.png'), pageName: 'evil.png' }), 'TEMPLATE_NAME_INVALID');
    await refused(library, good(zhang, { skel: Buffer.from('garbage that is no skeleton') }), 'TEMPLATE_SKELETON_UNREADABLE');
    await refused(library, good(zhang, { skel: skel.subarray(0, skel.length - 200) }), 'TEMPLATE_SKELETON_UNREADABLE');
    const doc = readSkel(skel);
    await refused(library, good(zhang, { skel: writeSkel({ ...doc, version: '3.8.99' }) }), 'TEMPLATE_VERSION_UNSUPPORTED', /3\.8\.99/u);
    // Spine 4 starts with eight bytes of hash instead of a string.
    await refused(library, good(zhang, { skel: Buffer.concat([Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 7]), Buffer.from('4.1.23'), Buffer.alloc(200)]) }), 'TEMPLATE_VERSION_UNSUPPORTED', /4\.1\.23/u);
    const name = zhang.template.runtimeSets[0].parts[0].regionName;
    await refused(library, good(zhang, { atlas: atlas.replace(`\n${name}\n`, '\nsomething-else\n') }), 'TEMPLATE_REGION_MISSING', new RegExp(name, 'u'));
    const block = new RegExp(`\\n${name}\\n(?:  .*\\n)+`, 'u').exec(atlas)[0].slice(1);
    await refused(library, good(zhang, { atlas: `${atlas}${atlas.endsWith('\n') ? '' : '\n'}${block}` }), 'TEMPLATE_REGION_DUPLICATE', new RegExp(name, 'u'));
    // The same rectangle under another name is how Spine packs equal pictures; a part of it is not.
    const moved = block.replace(name, 'extra').replace(/xy: (\d+), (\d+)/u, (_, x, y) => `xy: ${Number(x) + 1}, ${y}`), add = (text) => good(zhang, { atlas: `${atlas}${atlas.endsWith('\n') ? '' : '\n'}${text}` });
    ok(await post(library, 'drafts', add(block.replace(name, 'extra')))); await post(library, 'discard', { templateId: fs.readdirSync(path.join(library.root, '_上传中'))[0] });
    await refused(library, add(moved), 'TEMPLATE_REGION_OVERLAP', /extra/u);
    await refused(library, good(zhang, { skel: writeSkel({ ...doc, skins: [...doc.skins, { ...structuredClone(doc.skins[0]), isDefault: false, name: 1 }] }) }), 'TEMPLATE_SKINS_MANY');
    await refused(library, good(zhang, { skel: writeSkel({ ...doc, animations: [] }) }), 'TEMPLATE_NO_ANIMATION');
    const decoded = decodeStrictRgbaPng(page, { alphaMode: 'associated' }), straight = unpremultiply({ width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) });
    await refused(library, good(zhang, { page: encodeStrictRgbaPng({ ...straight, alphaMode: 'straight' }) }), 'TEMPLATE_NOT_PMA');
    await refused(library, { files: [{ path: 'a.skel', base64: '***' }] }, 'TEMPLATE_UPLOAD_INVALID');
    assert.deepEqual(fs.readdirSync(path.join(library.root, '_上传中')), [], 'nothing is left of what was refused');
  },
  async aSavedTemplateCanBeReskinned() {
    const library = libraryAt('saved'), template = await addTemplate(library, { kinds: partKindsOf(zhang.template) });
    const listed = catalogOf(library).templates;
    assert.equal(listed.length, 1); assert.deepEqual(listed[0], template);
    assert.deepEqual([template.templateKey, template.custom.name, template.custom.code, template.status], ['301新兵', '新兵', '301', 'ready']);
    assert.match(template.version, /^sha256-[0-9a-f]{64}$/u);
    assert.equal(isTemplateReskinReady(template), true);
    assert.deepEqual(classifyParts(template).map((part) => part.lane), classifyParts(zhang.template).map((part) => part.lane));
    assert.deepEqual(template.custom.weapon, RESKIN_PRESETS['222短刀兵'].weapon);
    for (const file of template.files) { const served = library.serve(file.url); assert.equal(sha(served.bytes), file.sha256); assert.equal(served.immutable, true); }
    const thumb = library.serve(`/template-assets/${template.templateId}/${template.version}/thumb.png`), picture = decodeStrictRgbaPng(new Uint8Array(thumb.bytes), { alphaMode: 'straight' });
    assert.equal(thumb.contentType, 'image/png');
    assert.ok(Math.max(picture.width, picture.height) === 240 && picture.rgba.some((value, at) => at % 4 === 3 && value === 255), `${picture.width}×${picture.height}`);
    assert.deepEqual(fs.readdirSync(path.join(library.root, '_上传中')), []);
    assert.equal((await post(library, 'save', rules(template))).body.error.code, 'TEMPLATE_DRAFT_GONE', 'saved twice');
  },
  async whatTheUploaderSaysIsChecked() {
    const library = libraryAt('checked'), draft = ok(await post(library, 'drafts', good())), { kinds } = draft.custom, [first, ...rest] = Object.keys(kinds);
    for (const [changes, code] of [
      [{ name: '  ' }, 'TEMPLATE_LABEL_NAME'], [{ name: '长'.repeat(21) }, 'TEMPLATE_LABEL_NAME'], [{ name: 'a/b' }, 'TEMPLATE_LABEL_NAME'], [{ name: 5 }, 'TEMPLATE_LABEL_NAME'],
      [{ code: '3-1' }, 'TEMPLATE_LABEL_CODE'], [{ code: '1234567890123' }, 'TEMPLATE_LABEL_CODE'],
      [{ kinds: Object.fromEntries(rest.map((name) => [name, kinds[name]])) }, 'TEMPLATE_KINDS_INVALID'], [{ kinds: { ...kinds, extra: 'body' } }, 'TEMPLATE_KINDS_INVALID'],
      [{ kinds: { ...kinds, [first]: 'cloak' } }, 'TEMPLATE_KINDS_INVALID'], [{ kinds: null }, 'TEMPLATE_KINDS_INVALID'],
      [{ kinds: Object.fromEntries(Object.keys(kinds).map((name) => [name, 'effect'])) }, 'TEMPLATE_KINDS_NOTHING_TO_DRAW'],
      [{ idleAnimation: 'no-such' }, 'TEMPLATE_IDLE_INVALID'], [{ faces: 'up' }, 'TEMPLATE_FACES_INVALID'],
    ]) { const reply = await post(library, 'save', rules(draft, changes)); assert.deepEqual([reply.status, reply.body.error?.code], [400, code], JSON.stringify(changes).slice(0, 80)); }
    // Still there after every refusal, and the shipped ones' names are taken too.
    for (const label of [{ name: '短刀兵', code: '222' }, { name: '主角1', code: '' }]) assert.deepEqual((await post(library, 'save', rules(draft, label))).body, { error: { code: 'TEMPLATE_LABEL_TAKEN', detail: '' } });
    ok(await post(library, 'save', rules(draft, { name: ' 短刀兵 ', code: '', faces: 'left' })));
    assert.equal(catalogOf(library).templates[0].custom.name, '短刀兵');
    assert.equal(catalogOf(library).templates[0].custom.faces, 'left');
  },
  async twoPeopleSavingTheSameName() {
    const library = libraryAt('race'), drafts = [ok(await post(library, 'drafts', good())), ok(await post(library, 'drafts', good()))];
    const replies = await Promise.all(drafts.map((draft) => post(library, 'save', rules(draft))));
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
    assert.equal(catalogOf(library).templates.length, 1);
    // The one who was told can save under another name without uploading again.
    ok(await post(library, 'save', rules(drafts[replies.findIndex((reply) => reply.status === 409)], { name: '新兵二' })));
    assert.equal(catalogOf(library).templates.length, 2);
  },
  async changesMakeVersionsAndKeepOldOnes() {
    const library = libraryAt('versions'), before = await addTemplate(library), change = (template, changes) => ({ ...rules(template), name: template.custom.name, code: template.custom.code, kinds: template.custom.kinds, expectedUpdatedAt: template.custom.updatedAt, ...changes });
    const renamed = ok(await post(library, 'update', change(before, { name: '老兵' })));
    assert.deepEqual([renamed.version, renamed.custom.name, renamed.templateId], [before.version, '老兵', before.templateId]);
    assert.equal((await post(library, 'update', change(before, { name: '别的' }))).body.error.code, 'TEMPLATE_CHANGED_BY_OTHER', 'built on what somebody else has changed since');
    const name = Object.keys(renamed.custom.kinds).find((region) => renamed.custom.kinds[region] === 'body');
    const changed = ok(await post(library, 'update', change(renamed, { kinds: { ...renamed.custom.kinds, [name]: 'effect' } })));
    assert.notEqual(changed.version, before.version);
    assert.deepEqual(catalogOf(library).templates.map((template) => template.version), [changed.version]);
    const old = library.serve(`/template-library/versions/${before.templateId}/${before.version}.json`).json;
    assert.deepEqual([old.version, old.custom.kinds[name], old.custom.name], [before.version, 'body', '老兵']);
    for (const file of [...old.files, ...changed.files]) assert.equal(sha(library.serve(file.url).bytes), file.sha256);
    const back = ok(await post(library, 'update', change(changed, { kinds: renamed.custom.kinds })));
    assert.equal(back.version, before.version, 'the same rules are the same version');
    assert.equal((await post(library, 'update', change(back, { name: '短刀兵', code: '222' }))).body.error.code, 'TEMPLATE_LABEL_TAKEN');
  },
  async customLabelsAreValidatedVersionedAndBackwardsCompatible() {
    const library = libraryAt('labels');
    const draft = ok(await post(library, 'drafts', good()));
    const regions = Object.keys(draft.custom.kinds);
    const [first, second] = regions;
    for (const badLabels of [[], 'TORSO', { no_such_region: 'TORSO' }, { [first]: 123 }, { [first]: '中文' }]) {
      const reply = await post(library, 'save', rules(draft, { labels: badLabels }));
      assert.deepEqual([reply.status, reply.body.error?.code], [400, 'TEMPLATE_LABELS_INVALID'], JSON.stringify(badLabels));
    }
    // Saving without labels stays backwards compatible.
    const plain = ok(await post(library, 'save', rules(draft)));
    assert.equal(plain.custom.labels, undefined);
    // Saving a second template directly with labels persists normalized uppercase ASCII labels.
    const draft2 = ok(await post(library, 'drafts', good()));
    const withLabels = ok(await post(library, 'save', rules(draft2, { name: '标签兵', code: '302', labels: { [first]: ' l shin ', [second]: '   ' } })));
    assert.deepEqual(withLabels.custom.labels, { [first]: 'L SHIN' });
    // Updating only labels creates a new version while preserving the old one.
    const change = (template, changes) => ({ ...rules(template), name: template.custom.name, code: template.custom.code, kinds: template.custom.kinds, expectedUpdatedAt: template.custom.updatedAt, ...changes });
    const labeled = ok(await post(library, 'update', change(plain, { labels: { [first]: 'torso' } })));
    assert.notEqual(labeled.version, plain.version);
    assert.deepEqual(labeled.custom.labels, { [first]: 'TORSO' });
    assert.deepEqual(catalogOf(library).templates.find((t) => t.templateId === plain.templateId).custom.labels, { [first]: 'TORSO' });
    assert.equal(library.serve(`/template-library/versions/${plain.templateId}/${plain.version}.json`).json.custom.labels, undefined);
    // Clearing labels returns to the original version hash cleanly.
    const cleared = ok(await post(library, 'update', change(labeled, { labels: {} })));
    assert.equal(cleared.version, plain.version);
    assert.equal(cleared.custom.labels, undefined);
  },
  async deletedTemplatesServeTheirRunsAndComeBack() {
    const library = libraryAt('deleted'), template = await addTemplate(library), address = `/template-library/versions/${template.templateId}/${template.version}.json`;
    assert.equal((await post(library, 'delete', { templateId: template.templateId, expectedUpdatedAt: 'old' })).body.error.code, 'TEMPLATE_CHANGED_BY_OTHER');
    ok(await post(library, 'delete', { templateId: template.templateId, expectedUpdatedAt: template.custom.updatedAt }));
    const { templates, deleted } = catalogOf(library);
    assert.equal(templates.length, 0); assert.deepEqual(deleted.map(({ templateId, name, code }) => ({ templateId, name, code })), [{ templateId: template.templateId, name: '新兵', code: '301' }]);
    assert.equal(library.serve(address).json.version, template.version);
    for (const file of template.files) assert.equal(sha(library.serve(file.url).bytes), file.sha256);
    const second = await addTemplate(library);
    assert.equal((await post(library, 'restore', { templateId: template.templateId })).body.error.code, 'TEMPLATE_LABEL_TAKEN');
    ok(await post(library, 'delete', { templateId: second.templateId, expectedUpdatedAt: second.custom.updatedAt }));
    const restored = ok(await post(library, 'restore', { templateId: template.templateId }));
    assert.equal(restored.version, template.version);
    assert.notEqual(restored.custom.updatedAt, template.custom.updatedAt, 'a page that still shows it as it was cannot change it unseen');
    assert.deepEqual(catalogOf(library).deleted.map((entry) => entry.templateId), [second.templateId]);
    assert.equal((await post(library, 'restore', { templateId: template.templateId })).body.error.code, 'TEMPLATE_NOT_FOUND');
  },
  async aBrokenTemplateIsTheOnlyOneMissing() {
    const library = libraryAt('broken'), first = await addTemplate(library), second = await addTemplate(library, { name: '坏的' }), third = await addTemplate(library, { name: '也坏的' });
    fs.writeFileSync(path.join(library.root, second.templateId, 'template.json'), '{ broken');
    fs.rmSync(path.join(library.root, third.templateId, 'versions'), { recursive: true });
    fs.mkdirSync(path.join(library.root, 'custom-aaaaaaaaaaaa')); fs.writeFileSync(path.join(library.root, '说明.txt'), 'x');
    assert.deepEqual(catalogOf(library).templates.map((template) => template.templateId), [first.templateId]);
    assert.ok(logged.some((entry) => entry.event === 'template-unreadable' && entry.templateId === second.templateId));
  },
  async oldDraftsAreCleared() {
    const library = libraryAt('drafts'), forgotten = ok(await post(library, 'drafts', good())), place = path.join(library.root, '_上传中', forgotten.templateId);
    const longAgo = new Date(clock - 25 * 60 * 60 * 1000);
    fs.utimesSync(place, longAgo, longAgo);
    const fresh = ok(await post(library, 'drafts', good()));
    fs.utimesSync(path.join(library.root, '_上传中', fresh.templateId), new Date(clock), new Date(clock));
    assert.deepEqual(fs.readdirSync(path.join(library.root, '_上传中')), [fresh.templateId]);
    assert.equal((await post(library, 'save', rules(forgotten))).body.error.code, 'TEMPLATE_DRAFT_GONE');
    ok(await post(library, 'discard', { templateId: fresh.templateId }));
    assert.deepEqual(fs.readdirSync(path.join(library.root, '_上传中')), []);
  },
  async nothingOutsideTheLibraryIsServedOrTouched() {
    const library = libraryAt('paths'), template = await addTemplate(library), assets = `/template-assets/${template.templateId}/${template.version}`;
    fs.writeFileSync(path.join(library.root, 'secret.txt'), 'secret');
    for (const address of [`${assets}/template.json`, `${assets}/..%2f..%2ftemplate.json`, `${assets}/../../secret.txt`, `${assets}/export/..%5c..%5ctemplate.json`, `${assets}/export`, `${assets}/`, `/template-assets/custom-..%2f/${template.version}/secret.txt`,
      `/template-assets/${template.templateId}/draft/export/hero.skel`, `/template-library/versions/${template.templateId}/template.json`, `/template-library/versions/..%2f..%2f/x.json`, `/template-library/current/..%2f..%2f.json`, `/template-library/current/not-an-id.json`, `/template-library/current/${template.templateId}`, '/template-library/', '/template-library/versions/%', `${assets}/versions/${template.version}.json`]) assert.equal(library.serve(address).status, 404, address);
    for (const action of ['discard', 'restore', 'delete', 'update', 'save']) assert.equal((await post(library, action, { templateId: '../custom-aaaaaaaaaaaa' })).status, 404, action);
    assert.equal((await library.dispatch({ method: 'GET', pathname: '/api/template-library/save', body: null })).status, 404);
    assert.equal((await post(library, 'constructor', {})).status, 404);
    assert.equal(library.handles('/template-assets/205张让/x'), false); assert.equal(library.handles('/template-assets/catalog.json'), false);
    // An uploaded path is a name to compare, never a place to write to.
    const before = fs.readdirSync(workRoot).sort();
    ok(await post(library, 'drafts', upload([['../../../up.skel', zhang.skel], ['C:\\x\\up.atlas', zhang.atlas], [`/etc/${zhang.pageName}`, zhang.page]])));
    assert.deepEqual(fs.readdirSync(workRoot).sort(), before); assert.equal(fs.existsSync(path.join(codeRoot, 'up.skel')), false);
  },
  async lightweightIndexCurrentEndpointAndCacheInvalidation() {
    const library = libraryAt('index-cache');
    const first = await addTemplate(library, { name: '快载甲', code: '801' });
    clock += 1000;
    const second = await addTemplate(library, { name: '快载乙', code: '802' });

    const idx1 = library.serve('/template-library/index.json');
    assert.equal(idx1.status, 200);
    assert.ok(idx1.etag && idx1.etag.startsWith('"tli-'));
    assert.equal(idx1.json.templates.length, 2);
    assert.deepEqual(
      idx1.json.templates.map((t) => ({ id: t.templateId, key: t.templateKey, version: t.version, name: t.name, code: t.code })),
      [
        { id: second.templateId, key: '802快载乙', version: second.version, name: '快载乙', code: '802' },
        { id: first.templateId, key: '801快载甲', version: first.version, name: '快载甲', code: '801' },
      ],
    );
    // Lightweight index omits heavy runtimeSets / templateDna / rigProfile payloads.
    for (const item of idx1.json.templates) {
      assert.equal('runtimeSets' in item, false);
      assert.equal('custom' in item, false);
    }
    // Cached repeat call keeps identical ETag and precomputed gzip buffer.
    const idx2 = library.serve('/template-library/index.json');
    assert.equal(idx2.etag, idx1.etag);
    assert.ok(idx2.getGzipBytes().length > 0 && idx2.getGzipBytes().length <= idx2.getJsonBytes().length);

    // Single current-template endpoint serves full StaticTemplate and excludes deleted templates.
    const cur1 = library.serve(`/template-library/current/${first.templateId}.json`);
    assert.equal(cur1.status, 200);
    assert.deepEqual(cur1.json, first);
    assert.ok(cur1.etag && cur1.etag.startsWith('"tlv-'));

    // Renaming updates ETag and invalidates index, catalog, and current caches cleanly.
    const renamed = ok(await post(library, 'update', {
      ...rules(first),
      name: '快载甲改',
      code: '801',
      kinds: first.custom.kinds,
      expectedUpdatedAt: first.custom.updatedAt,
    }));
    const idx3 = library.serve('/template-library/index.json');
    assert.notEqual(idx3.etag, idx1.etag);
    assert.equal(idx3.json.templates.find((t) => t.templateId === first.templateId)?.name, '快载甲改');
    const cur2 = library.serve(`/template-library/current/${first.templateId}.json`);
    assert.notEqual(cur2.etag, cur1.etag);
    assert.equal(cur2.json.custom.name, '快载甲改');

    // Deleting removes from index and returns 404 on /current/, while keeping /versions/ intact for runs.
    ok(await post(library, 'delete', { templateId: first.templateId, expectedUpdatedAt: renamed.custom.updatedAt }));
    const idx4 = library.serve('/template-library/index.json');
    assert.deepEqual(idx4.json.templates.map((t) => t.templateId), [second.templateId]);
    assert.deepEqual(idx4.json.deleted.map((d) => d.templateId), [first.templateId]);
    assert.equal(library.serve(`/template-library/current/${first.templateId}.json`).status, 404);
    assert.equal(library.serve(`/template-library/versions/${first.templateId}/${first.version}.json`).status, 200);
  },
  async hiddenTemplatesStayOutOfIndexAndCatalogWhileServingExistingRuns() {
    const library = libraryAt('hidden-flag');
    const visible = await addTemplate(library, { name: '常驻甲', code: '901' });
    clock += 1000;
    const hidden = await addTemplate(library, { name: '暂藏乙', code: '902' });

    const beforeIdx = library.serve('/template-library/index.json');
    assert.equal(beforeIdx.json.templates.length, 2);

    const hiddenMetaFile = path.join(library.root, hidden.templateId, 'template.json');
    const meta = JSON.parse(fs.readFileSync(hiddenMetaFile, 'utf8'));
    fs.writeFileSync(hiddenMetaFile, `${JSON.stringify({ ...meta, hidden: true }, null, 1)}\n`);

    const afterIdx = library.serve('/template-library/index.json');
    assert.notEqual(afterIdx.etag, beforeIdx.etag);
    assert.deepEqual(afterIdx.json.templates.map((t) => t.templateId), [visible.templateId]);
    assert.deepEqual(afterIdx.json.deleted, []);
    assert.deepEqual(catalogOf(library).templates.map((t) => t.templateId), [visible.templateId]);

    // Existing runs on the hidden template can still read its pinned version and assets.
    assert.equal(library.serve(`/template-library/versions/${hidden.templateId}/${hidden.version}.json`).status, 200);
    for (const file of hidden.files) assert.equal(library.serve(file.url).status, 200);

    // Unhiding restores it immediately without touching versions.
    fs.writeFileSync(hiddenMetaFile, `${JSON.stringify(meta, null, 1)}\n`);
    assert.equal(library.serve('/template-library/index.json').json.templates.length, 2);
  },
});
fs.rmSync(workRoot, { recursive: true, force: true });
