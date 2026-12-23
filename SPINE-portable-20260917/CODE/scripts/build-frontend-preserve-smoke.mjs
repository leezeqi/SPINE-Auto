#!/usr/bin/env node
// Task 1: `toolchain-command.mjs build-frontend` rebuilds the app bundle without touching
// the prebuilt template data in dist/, and leaves a build receipt that matches the result.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCurrentProductBuildSnapshot } from './role-production-v3/product-source-snapshot.mjs';

const codeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(codeRoot, 'dist');
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const catalog = JSON.parse(fs.readFileSync(path.join(dist, 'template-assets', 'catalog.json'), 'utf8'));
const zhangRang = catalog.templates.find((t) => t.templateId === '205张让');
assert.ok(zhangRang, '205张让 must already be in dist/template-assets');
const guarded = [
  path.join(dist, 'template-assets', 'catalog.json'),
  path.join(dist, 'template-assets', 'workflow-psd', 'catalog.json'),
  path.join(dist, 'template-assets', '205张让', zhangRang.version, 'export', 'enemy_0205.png'),
  path.join(dist, 'workflow-background-assets', 'manifest.json'),
];
const before = Object.fromEntries(guarded.map((file) => [file, sha(file)]));

// Plant a leftover chunk: the build must remove it.
const planted = path.join(dist, 'assets', 'stale-leftover-chunk.js');
fs.writeFileSync(planted, '// leftover from an older build\n');
const buildStartedAt = Date.now();
const run = spawnSync(process.execPath, [path.join(codeRoot, 'scripts', 'toolchain-command.mjs'), 'build-frontend'], {
  cwd: codeRoot, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
});
if (run.status !== 0) {
  process.stderr.write(run.stdout ?? ''); process.stderr.write(run.stderr ?? '');
}
assert.equal(run.status, 0, 'build-frontend must exit 0');

for (const file of guarded) assert.equal(sha(file), before[file], `unchanged: ${path.relative(codeRoot, file)}`);

const indexHtml = path.join(dist, 'index.html');
assert.ok(fs.existsSync(indexHtml), 'dist/index.html exists');
const html = fs.readFileSync(indexHtml, 'utf8');
const entry = /src="\/assets\/([^"]+\.js)"/u.exec(html);
assert.ok(entry, 'index.html references an entry chunk');
assert.ok(fs.existsSync(path.join(dist, 'assets', entry[1])), 'entry chunk exists');
assert.equal(fs.existsSync(planted), false, 'planted leftover chunk was removed');
// Old chunks were cleared: every file in dist/assets was written by this build.
// (Vite also emits worker chunks that no other chunk names, so reachability is not the test.)
const assetsDir = path.join(dist, 'assets');
const stale = fs.readdirSync(assetsDir).filter((name) => fs.statSync(path.join(assetsDir, name)).mtimeMs < buildStartedAt - 1000);
assert.deepEqual(stale, [], 'no files from earlier builds left in dist/assets');

buildCurrentProductBuildSnapshot(); // throws PRODUCT_E2E_BUILD_RECEIPT_STALE if the receipt does not match
console.log(JSON.stringify({ passed: true, guardedFiles: guarded.length, assetFiles: fs.readdirSync(assetsDir).length }));
