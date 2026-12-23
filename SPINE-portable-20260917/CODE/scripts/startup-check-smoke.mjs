#!/usr/bin/env node
// Clean-up D2/D3/D4 (2026-12-01): the startup check validates what the product runs on (private
// Node, npm packages, Python, licences) and no longer needs the reinstall kit in vendor/ or the
// Playwright browsers. Checked against a throw-away copy of the package that lacks them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codeRoot, runTests } from './reskin-test-lib.mjs';
import { ToolchainValidationError, validateInstalledToolchain } from './toolchain-validation.mjs';

/** A package copy that links the real runtime folders but has no vendor kit and no Playwright browsers. */
function slimRoot({ withPython = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slim-'));
  const link = (relative) => { fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true }); fs.symlinkSync(path.join(codeRoot, relative), path.join(root, relative), 'junction'); };
  for (const file of ['package.json', 'package-lock.json', 'toolchain.lock.json', 'third-party-reference-ledger.json']) fs.copyFileSync(path.join(codeRoot, file), path.join(root, file));
  for (const folder of ['.toolchain/node', '.toolchain/npm-workspace', ...(withPython ? ['.toolchain/python'] : []), 'vendor/licenses', 'src', 'scripts', 'workers']) link(folder);
  return root;
}
const cleanup = (root) => fs.rmSync(root, { recursive: true, force: true });

await runTests({
  async 'startup check passes without the reinstall kit or Playwright'() {
    const root = slimRoot();
    try {
      const report = await validateInstalledToolchain(root);
      assert.equal(report.ok, true);
      assert.equal('playwrightBrowsers' in report.paths, false, 'no Playwright browser path in the report');
    } finally { cleanup(root); }
  },
  async 'full build is refused and leaves the template data alone'() {
    // The full build empties dist and rebuilds templates from sources this package no longer ships.
    // Check the guard in the source first, so a missing guard can never run against real data.
    const source = fs.readFileSync(path.join(codeRoot, 'scripts', 'toolchain-command.mjs'), 'utf8');
    const branch = source.slice(source.indexOf("if (command === 'build') {"), source.indexOf("} else if (command === 'build-frontend')"));
    assert.ok(branch.length > 0, 'build branch found');
    assert.match(branch, /^if \(command === 'build'\) \{\s*\n\s*process\.stderr\.write\([^\n]*\);\s*process\.exit\(20\);\s*\n\}?/u, 'build refuses before doing anything');
    assert.equal(/buildTemplateAssets|emptyOutDir|await build\(/u.test(branch), false, 'build branch does no work');
    const catalog = path.join(codeRoot, 'dist', 'template-assets', 'catalog.json');
    const before = fs.statSync(catalog).mtimeMs;
    const { spawnSync } = await import('node:child_process');
    const run = spawnSync(process.execPath, [path.join(codeRoot, 'scripts', 'toolchain-command.mjs'), 'build'], { cwd: codeRoot, encoding: 'utf8', windowsHide: true });
    assert.equal(run.status, 20, run.stderr);
    assert.match(run.stderr, /build-frontend/u);
    assert.equal(fs.statSync(catalog).mtimeMs, before, 'catalog untouched');
  },
  async 'startup check still fails when the private Python is missing'() {
    const root = slimRoot({ withPython: false });
    try {
      await assert.rejects(validateInstalledToolchain(root), (error) => error instanceof ToolchainValidationError);
    } finally { cleanup(root); }
  },
});
