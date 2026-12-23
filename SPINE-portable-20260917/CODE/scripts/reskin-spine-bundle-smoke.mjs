#!/usr/bin/env node
// Verifies automatic Spine-editor bundle helpers: 1x atlas unpacking, editor .skel imagesPath
// normalization, launcher file encoding/syntax, zip packaging, and optional Spine CLI host.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync, zipSync } from '../.toolchain/npm-workspace/node_modules/fflate/esm/index.mjs';
import { decodeStrictRgbaPng, encodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { parseAtlasText } from '../src/modules/reskin/core/atlasWrite.ts';
import { sharpenOutput, sharpBase } from '../src/modules/reskin/core/sharpOutput.ts';
import { readSkel, refString } from '../src/modules/reskin/skel/codec.ts';
import { setupWorldTransforms } from '../src/modules/reskin/skel/pose.ts';
import {
  buildCleanSingleSkinEditorBundle,
  buildSpineProjectHelperFiles,
  EDITOR_POSE_REF_REGION,
  EDITOR_POSE_REF_SLOT,
  isSafeRegionPath,
  normalizeEditorSkelBytes,
  SPINE_LAUNCHER_CMD,
  SPINE_PROJECT_DIR,
  spineProjectBaseName,
  unpackAtlasRegionsTo1x,
} from '../src/modules/reskin/spineBundle.ts';
import { createSpineProjectHost } from './host-modules/spineProjectHost.mjs';
import { codeRoot, loadDistTemplate, makeImage, pixelAt, runTests } from './reskin-test-lib.mjs';

globalThis.self ??= globalThis;
globalThis.window ??= globalThis;
const quietErr = console.error;
console.error = (...args) => { if (!String(args[0]).includes('3.8.75 is deprecated')) quietErr(...args); };
const spine = await import(pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', '@pixi-spine', 'runtime-3.8', 'lib', 'index.mjs')).href);
const pixiLoader = {
  newRegionAttachment: (_s, name, p) => Object.assign(new spine.RegionAttachment(name), { path: p }),
  newMeshAttachment: (_s, name, p) => Object.assign(new spine.MeshAttachment(name), { path: p }),
  newBoundingBoxAttachment: (_s, name) => new spine.BoundingBoxAttachment(name),
  newPathAttachment: (_s, name) => new spine.PathAttachment(name),
  newPointAttachment: (_s, name) => new spine.PointAttachment(name),
  newClippingAttachment: (_s, name) => new spine.ClippingAttachment(name),
};
const readPixiSkeleton = (bytes) => {
  const data = new spine.SkeletonBinary(pixiLoader).readSkeletonData(bytes);
  const skel = new spine.Skeleton(data);
  skel.setToSetupPose();
  skel.updateWorldTransform();
  return { data, skel };
};

const decode = (bytes) => {
  const d = decodeStrictRgbaPng(bytes, { alphaMode: 'associated' });
  return { width: d.width, height: d.height, rgba: new Uint8Array(d.rgba) };
};
const encode = (image) => encodeStrictRgbaPng({ width: image.width, height: image.height, alphaMode: 'straight', rgba: image.rgba });

await runTests({
  baseNameAndRegionPathGuards() {
    assert.equal(spineProjectBaseName('enemy_0201.skel.bytes'), 'enemy_0201');
    assert.equal(spineProjectBaseName('dir/hero.skel'), 'hero');
    assert.equal(spineProjectBaseName('CON.skel'), 'spine-project');
    assert.equal(isSafeRegionPath('tou'), true);
    assert.equal(isSafeRegionPath('tx/40001'), true);
    for (const bad of ['', '../x', 'a/../b', '/abs', 'a\\b', 'a:b', 'con', 'a/nul/b', 'trail.']) {
      assert.equal(isSafeRegionPath(bad), false, bad);
    }
  },
  normalizesImagesPathWithoutMutatingNullNonessential() {
    const zhangrang = loadDistTemplate('205张让');
    const zrBytes = zhangrang.readBytes(zhangrang.runtime.skeletonPath);
    assert.equal(normalizeEditorSkelBytes(zrBytes), zrBytes, 'already ./images/ returns same bytes');

    const shuangdao = loadDistTemplate('217双刀兵');
    const sdBytes = shuangdao.readBytes(shuangdao.runtime.skeletonPath);
    assert.equal(readSkel(sdBytes).nonessential, null);
    assert.equal(normalizeEditorSkelBytes(sdBytes), sdBytes, 'null nonessential stays intact');

    const zhangfei = loadDistTemplate('500魔神张飞');
    const zfBytes = zhangfei.readBytes(zhangfei.runtime.skeletonPath);
    assert.equal(readSkel(zfBytes).nonessential.imagesPath, './images2/');
    const patched = normalizeEditorSkelBytes(zfBytes);
    assert.notEqual(patched, zfBytes);
    const patchedDoc = readSkel(patched);
    assert.equal(patchedDoc.version, '3.8.75');
    assert.equal(patchedDoc.nonessential.imagesPath, './images/');
  },
  unpacks1xAnd2xAtlasesToExact1xStraightAlpha() {
    const zhangrang = loadDistTemplate('205张让');
    const atlasText = new TextDecoder().decode(zhangrang.readBytes(zhangrang.runtime.atlasPath));
    const pagePma = zhangrang.loadPagePma();
    const unpacked1x = unpackAtlasRegionsTo1x(atlasText, [{ name: zhangrang.runtime.pages[0].pageName, image: pagePma }], 1);
    const byName1x = new Map(unpacked1x.map((entry) => [entry.regionName, entry.image]));
    assert.equal(unpacked1x.length, parseAtlasText(atlasText).pages[0].regions.length);
    for (const part of zhangrang.runtime.parts) {
      const img = byName1x.get(part.regionName);
      assert.ok(img, `missing ${part.regionName}`);
      assert.equal(img.width, part.region.originalWidth, `${part.regionName} width`);
      assert.equal(img.height, part.region.originalHeight, `${part.regionName} height`);
    }

    const base = sharpBase(atlasText, [pagePma]);
    const sharp = sharpenOutput({ atlasText, pages: [{ width: pagePma.width, height: pagePma.height }], base, pictures: new Map() });
    const unpacked2x = unpackAtlasRegionsTo1x(sharp.atlasText, sharp.pagesPma, 2);
    const byName2x = new Map(unpacked2x.map((entry) => [entry.regionName, entry.image]));
    assert.equal(unpacked2x.length, unpacked1x.length);
    for (const part of zhangrang.runtime.parts) {
      const img = byName2x.get(part.regionName);
      assert.ok(img, `missing 2x->1x ${part.regionName}`);
      assert.equal(img.width, part.region.originalWidth, `2x->1x ${part.regionName} width`);
      assert.equal(img.height, part.region.originalHeight, `2x->1x ${part.regionName} height`);
    }
  },
  launcherFilesEncodingAndPowerShellSyntax() {
    const helper = buildSpineProjectHelperFiles({ baseName: "O'Brien & 张宝", editorSkelPath: "O'Brien & 张宝.skel", spineFileName: "O'Brien & 张宝.spine" });
    const cmdBytes = helper[SPINE_LAUNCHER_CMD];
    const ps1Bytes = helper[`${SPINE_PROJECT_DIR}/open-spine.ps1`];
    const cfgBytes = helper[`${SPINE_PROJECT_DIR}/config.json`];
    assert.ok(cmdBytes && ps1Bytes && cfgBytes);
    assert.ok(cmdBytes.every((b) => b < 128), 'cmd file must be pure ASCII');
    assert.deepEqual(Array.from(ps1Bytes.subarray(0, 3)), [0xef, 0xbb, 0xbf], 'ps1 must carry UTF-8 BOM for PowerShell 5.1');
    const cfg = JSON.parse(new TextDecoder().decode(cfgBytes));
    assert.equal(cfg.spineFileName, "O'Brien & 张宝.spine");

    if (process.platform === 'win32') {
      const tmp = path.join(os.tmpdir(), `open-spine-check-${process.pid}.ps1`);
      fs.writeFileSync(tmp, ps1Bytes);
      try {
        const res = spawnSync('powershell.exe', [
          '-NoProfile', '-Command',
          `$errors = $null; $null = [System.Management.Automation.Language.Parser]::ParseFile('${tmp.replace(/'/g, "''")}', [ref]$null, [ref]$errors); if ($errors.Count) { $errors | ForEach-Object { $_.Message }; exit 1 }`,
        ], { encoding: 'utf8', windowsHide: true });
        assert.equal(res.status, 0, res.stdout + res.stderr);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
  },
  buildReskinZipHelperEntriesRoundtrip() {
    const zhangrang = loadDistTemplate('205张让');
    const skelBytes = zhangrang.readBytes(zhangrang.runtime.skeletonPath);
    const atlasBytes = zhangrang.readBytes(zhangrang.runtime.atlasPath);
    const atlasText = new TextDecoder().decode(atlasBytes);
    const pageBytes = zhangrang.readBytes(zhangrang.runtime.pages[0].relativePath);
    const pagePma = decode(pageBytes);
    const images = unpackAtlasRegionsTo1x(atlasText, [{ name: zhangrang.runtime.pages[0].pageName, image: pagePma }], 1)
      .map(({ regionName, image }) => ({ regionName, png: encode(image) }));
    const helper = buildSpineProjectHelperFiles({ baseName: 'enemy_0205', editorSkelPath: 'enemy_0205.skel', spineFileName: 'enemy_0205.spine' });
    const entries = {
      'enemy_0205.skel.bytes': skelBytes,
      'enemy_0205.skel': skelBytes,
      'enemy_0205.spine': new Uint8Array([1, 2, 3]),
      'enemy_0205.atlas.txt': atlasBytes,
      'enemy_0205.png': pageBytes,
      ...Object.fromEntries(images.map(({ regionName, png }) => [`images/${regionName}.png`, png])),
      ...helper,
    };
    const zip = unzipSync(zipSync(entries));
    assert.deepEqual(zip['enemy_0205.skel.bytes'], skelBytes);
    assert.deepEqual(zip['enemy_0205.skel'], skelBytes);
    assert.deepEqual(zip['enemy_0205.spine'], new Uint8Array([1, 2, 3]));
    assert.ok(zip[SPINE_LAUNCHER_CMD]);
    assert.ok(zip[`${SPINE_PROJECT_DIR}/open-spine.ps1`]);
    assert.ok(zip[`${SPINE_PROJECT_DIR}/config.json`]);
    assert.equal(Object.keys(zip).filter((k) => k.startsWith('images/')).length, images.length);
  },
  async spineProjectHostGuardsAndGracefulFallback() {
    const unavailable = createSpineProjectHost({ cliPath: null });
    assert.deepEqual((await unavailable.dispatch({ method: 'GET', pathname: '/api/spine-project/status' })).body, { ok: true, available: false, version: '3.8.75' });
    assert.equal((await unavailable.dispatch({ method: 'POST', pathname: '/api/spine-project/build', body: { baseName: '../bad', skelBase64: 'AQ==' } })).status, 400);
    assert.equal((await unavailable.dispatch({ method: 'POST', pathname: '/api/spine-project/build', body: { baseName: 'ok', skelBase64: 'not*b64' } })).status, 400);
    assert.deepEqual((await unavailable.dispatch({ method: 'POST', pathname: '/api/spine-project/build', body: { baseName: 'ok', skelBase64: Buffer.from('abc').toString('base64') } })).body, { ok: false, code: 'SPINE_CLI_UNAVAILABLE' });

    const fakeBin = path.join(os.tmpdir(), `fake-spine-${process.pid}.exe`);
    fs.writeFileSync(fakeBin, 'stub');
    let seenArgs = null;
    let seenDir = null;
    try {
      const host = createSpineProjectHost({
        cliPath: fakeBin,
        runCli: async (_cli, args, cwd) => {
          seenArgs = args;
          seenDir = cwd;
          assert.ok(fs.existsSync(path.join(cwd, 'images')));
          assert.equal(fs.readFileSync(path.join(cwd, 'enemy_0201.skel'), 'utf8'), 'skel-data');
          fs.writeFileSync(path.join(cwd, 'enemy_0201.spine'), Buffer.from('spine-project-bytes'));
          return { code: 0, stderr: '', timedOut: false };
        },
      });
      assert.deepEqual((await host.dispatch({ method: 'GET', pathname: '/api/spine-project/status' })).body, { ok: true, available: true, version: '3.8.75' });
      const built = await host.dispatch({ method: 'POST', pathname: '/api/spine-project/build', body: { baseName: 'enemy_0201', skelBase64: Buffer.from('skel-data').toString('base64') } });
      assert.equal(built.status, 200);
      assert.equal(built.body.ok, true);
      assert.equal(built.body.fileName, 'enemy_0201.spine');
      assert.equal(Buffer.from(built.body.spineBase64, 'base64').toString('utf8'), 'spine-project-bytes');
      assert.deepEqual(seenArgs.slice(0, 2), ['-u', '3.8.75']);
      assert.equal(seenArgs[2], '-i');
      assert.equal(seenArgs[4], '-o');
      assert.equal(seenArgs[6], '-r');
      assert.equal(fs.existsSync(seenDir), false, 'temp dir removed');

      const failing = createSpineProjectHost({
        cliPath: fakeBin,
        runCli: async (_cli, _args, cwd) => { seenDir = cwd; return { code: 1, stderr: 'boom', timedOut: false }; },
      });
      assert.deepEqual((await failing.dispatch({ method: 'POST', pathname: '/api/spine-project/build', body: { baseName: 'enemy_0201', skelBase64: Buffer.from('skel-data').toString('base64') } })).body, { ok: false, code: 'SPINE_CLI_FAILED' });
      assert.equal(fs.existsSync(seenDir), false, 'temp dir removed on failure');

      // Verify images array validation & staging into tmpDir/images/ before Spine CLI `-r` runs.
      const badImg = await host.dispatch({
        method: 'POST',
        pathname: '/api/spine-project/build',
        body: { baseName: 'enemy_0201', skelBase64: Buffer.from('skel-data').toString('base64'), images: [{ regionName: '../escape', pngBase64: 'AQ==' }] },
      });
      assert.equal(badImg.status, 400);

      let stagedFiles = [];
      const hostWithImages = createSpineProjectHost({
        cliPath: fakeBin,
        runCli: async (_cli, _args, cwd) => {
          stagedFiles = [
            fs.existsSync(path.join(cwd, 'images', 'tou.png')),
            fs.existsSync(path.join(cwd, 'images', 'tx', '40001.png')),
          ];
          fs.writeFileSync(path.join(cwd, 'enemy_0201.spine'), Buffer.from('spine-with-images'));
          return { code: 0, stderr: '', timedOut: false };
        },
      });
      const samplePngB64 = Buffer.from(encode(makeImage(4, 4, () => [255, 128, 64, 255]))).toString('base64');
      const builtWithImgs = await hostWithImages.dispatch({
        method: 'POST',
        pathname: '/api/spine-project/build',
        body: {
          baseName: 'enemy_0201',
          skelBase64: Buffer.from('skel-data').toString('base64'),
          images: [
            { regionName: 'tou', pngBase64: samplePngB64 },
            { regionName: 'tx/40001', pngBase64: samplePngB64 },
          ],
        },
      });
      assert.equal(builtWithImgs.status, 200);
      assert.equal(builtWithImgs.body.ok, true);
      assert.deepEqual(stagedFiles, [true, true], 'all images staged into tmpDir/images before Spine CLI runs');
    } finally {
      fs.rmSync(fakeBin, { force: true });
    }
  },
  cleanSingleSkinEditorBundlePreservesFull2xAndCompensatesScale() {
    const zhangrang = loadDistTemplate('205张让');
    const skelBytes = zhangrang.readBytes(zhangrang.runtime.skeletonPath);
    const origDoc = readSkel(skelBytes);
    const atlasText = new TextDecoder().decode(zhangrang.readBytes(zhangrang.runtime.atlasPath));
    const pagePma = zhangrang.loadPagePma();
    const base = sharpBase(atlasText, [pagePma]);
    const sharp = sharpenOutput({
      atlasText,
      pages: [{ width: pagePma.width, height: pagePma.height }],
      base,
      pictures: new Map(),
    });

    const touPart = zhangrang.runtime.parts.find((p) => p.regionName === 'tou');
    assert.ok(touPart);
    const tou2x = makeImage(touPart.region.originalWidth * 2, touPart.region.originalHeight * 2, () => [240, 120, 60, 100]);
    const bundle = buildCleanSingleSkinEditorBundle({
      skeletonBytes: skelBytes,
      atlasText: sharp.atlasText,
      pagesPma: sharp.pagesPma,
      outputScale: 2,
      directStraightParts: new Map([['tou', tou2x]]),
      hiddenRegions: new Set(['fuchen1']),
    });

    const byName = new Map(bundle.images.map((e) => [e.regionName, e.image]));
    assert.equal(byName.has('fuchen1'), false, 'hidden part excluded from images/');
    const exportedTou = byName.get('tou');
    assert.ok(exportedTou);
    assert.equal(exportedTou.width, touPart.region.originalWidth * 2, '2x width preserved without 1x downscaling');
    assert.equal(exportedTou.height, touPart.region.originalHeight * 2, '2x height preserved without 1x downscaling');
    assert.deepEqual(pixelAt(exportedTou, 0, 0), [240, 120, 60, 100], 'straight-alpha pixel preserved without PMA loss');

    const editorDoc = readSkel(bundle.editorSkelBytes);
    assert.equal(editorDoc.skins.length, 1, 'Option B pure single default skin');
    assert.equal(editorDoc.skins[0].isDefault, true);
    assert.equal(editorDoc.nonessential?.imagesPath, './images/');

    // World dimensions of RegionAttachments must match original 1x world dimensions!
    const origRegions = new Map();
    for (const g of origDoc.skins[0].slots) {
      for (const e of g.entries) {
        if (e.attachment.type === 'region') {
          origRegions.set(`${g.slot}:${refString(origDoc, e.key)}`, e.attachment);
        }
      }
    }
    let checkedRegions = 0;
    for (const g of editorDoc.skins[0].slots) {
      for (const e of g.entries) {
        if (e.attachment.type === 'region') {
          const orig = origRegions.get(`${g.slot}:${refString(editorDoc, e.key)}`);
          assert.ok(orig);
          assert.ok(Math.abs(e.attachment.width * e.attachment.scaleX - orig.width * orig.scaleX) < 1e-3);
          assert.ok(Math.abs(e.attachment.height * e.attachment.scaleY - orig.height * orig.scaleY) < 1e-3);
          checkedRegions += 1;
        } else if (e.attachment.type === 'mesh') {
          assert.ok(e.attachment.nonessential, 'mesh nonessential synthesized');
          assert.ok(e.attachment.nonessential.edges.length >= 4, 'mesh hull edges synthesized');
        }
      }
    }
    assert.ok(checkedRegions > 0);
    // Verify Pixi-Spine 3.8 runtime loads the generated editor .skel cleanly.
    const { data } = readPixiSkeleton(bundle.editorSkelBytes);
    assert.equal(data.skins.length, 1);
  },
  synthesizesNullNonessentialInjectsPoseRefAndPurgesDeadAtlasSlices() {
    const shuangdao = loadDistTemplate('217双刀兵');
    const sdBytes = shuangdao.readBytes(shuangdao.runtime.skeletonPath);
    assert.equal(readSkel(sdBytes).nonessential, null, '217双刀兵 starts with null nonessential');
    const atlasText = new TextDecoder().decode(shuangdao.readBytes(shuangdao.runtime.atlasPath));
    const pagePma = shuangdao.loadPagePma();
    const world = setupWorldTransforms(readSkel(sdBytes));
    const poseRefImg = makeImage(512, 512, () => [180, 180, 180, 255]);

    const bundle = buildCleanSingleSkinEditorBundle({
      skeletonBytes: sdBytes,
      atlasText,
      pagesPma: [{ name: shuangdao.runtime.pages[0].pageName, image: pagePma }],
      outputScale: 1,
      poseReference: {
        image: poseRefImg,
        worldToImage: [2, 0, 0, -2, 512, 900],
        rootBoneWorld: world[0],
        guideSize: 1024,
      },
    });
    const doc = readSkel(bundle.editorSkelBytes);
    assert.ok(doc.nonessential !== null, 'synthesized nonessential block');
    assert.equal(doc.nonessential.fps, 30);
    assert.equal(doc.nonessential.imagesPath, './images/');
    assert.ok(doc.bones.every((b) => b.color !== null), 'all bone colors populated');
    assert.equal(doc.slots[0].name, EDITOR_POSE_REF_SLOT);
    assert.equal(doc.slots[0].attachment, 0, 'reference backdrop slot is unchecked by default');
    assert.ok(bundle.images.some((i) => i.regionName === EDITOR_POSE_REF_REGION), 'reference PNG emitted in images/');
    const { data, skel } = readPixiSkeleton(bundle.editorSkelBytes);
    assert.equal(data.slots[0].name, EDITOR_POSE_REF_SLOT);
    assert.equal(skel.slots[0].attachment, null, 'reference slot inactive on load');

    // Verify dead unreferenced atlas slices are purged (e.g. uploaded template custom-b78a865c4d47 225于禁 has 56 dead regions).
    const yujinDir = path.resolve(codeRoot, '..', 'assets', 'templates', 'custom-b78a865c4d47', 'files', 'export');
    if (fs.existsSync(yujinDir)) {
      const files = fs.readdirSync(yujinDir);
      const skelFile = files.find((f) => /\.skel(?:\.bytes)?$/iu.test(f));
      const atlasFile = files.find((f) => /\.atlas(?:\.txt)?$/iu.test(f));
      const pngFile = files.find((f) => /\.png$/iu.test(f));
      if (skelFile && atlasFile && pngFile) {
        const yjSkel = new Uint8Array(fs.readFileSync(path.join(yujinDir, skelFile)));
        const yjAtlas = fs.readFileSync(path.join(yujinDir, atlasFile), 'utf8');
        const yjPng = decode(new Uint8Array(fs.readFileSync(path.join(yujinDir, pngFile))));
        const totalAtlasRegions = parseAtlasText(yjAtlas).pages[0].regions.length;
        const yjBundle = buildCleanSingleSkinEditorBundle({
          skeletonBytes: yjSkel,
          atlasText: yjAtlas,
          pagesPma: [{ name: pngFile, image: yjPng }],
          outputScale: 1,
        });
        assert.ok(totalAtlasRegions > yjBundle.images.length + 30, `purged dead regions from 225于禁 (${totalAtlasRegions} -> ${yjBundle.images.length})`);
      }
    }
  },
});
