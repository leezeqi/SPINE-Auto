#!/usr/bin/env node
// Start-up on a colleague's computer (2026-12-10). The first start on a new computer builds the
// local workspace (about 4,000 files): 50 s on a fast SSD, minutes on a slower disk with antivirus.
// start.ps1 used to give up after about 113 s and kill the host in the middle of that work, which
// left a 5-minute workspace lock behind, so every later start failed too and no browser opened.
// These checks run the real start.ps1 against a throw-away package whose host is a stand-in.
// The slow-host check takes about two minutes. STARTUP_SMOKE_LAUNCHER=<path> runs another start.ps1.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { codeRoot, runTests } from './reskin-test-lib.mjs';

const launcherUnderTest = path.resolve(process.env.STARTUP_SMOKE_LAUNCHER || path.join(codeRoot, 'scripts', 'start.ps1'));
const OLD_BUDGET_SECONDS = 113;

// Stand-in for component-workspace-host.mjs; FAKE_HOST_MODE says how it behaves.
const FAKE_HOST = `import fs from 'node:fs';
import http from 'node:http';
fs.writeFileSync(process.env.FAKE_HOST_PID_FILE, String(process.pid));
const mode = process.env.FAKE_HOST_MODE;
const ready = mode === 'slow-ready';
const health = { schemaVersion: 'workspace-health-1', ok: true, recoveryReady: ready, roleProductionReady: ready, productMode: 'role-production-v3',
  runtimeInputFailure: ready ? null : { code: 'WORKSPACE_LOCK_BUSY', recoveryAction: 'retry-after-workspace-lease-expiry' } };
setTimeout(() => {
  if (mode === 'exit') process.exit(3);
  http.createServer((request, response) => { response.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(health)); })
    .listen(Number(process.env.COMPONENT_WORKSPACE_PORT), '127.0.0.1');
}, Number(process.env.FAKE_HOST_DELAY_MS || 0));
`;

/** A package copy that links the real toolchain, with the launcher under test and a stand-in host. */
function fakePackage() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-'));
  const root = path.join(base, 'CODE');
  const link = (relative) => { fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true }); fs.symlinkSync(path.join(codeRoot, relative), path.join(root, relative), 'junction'); };
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  for (const file of ['package.json', 'package-lock.json', 'toolchain.lock.json', 'third-party-reference-ledger.json']) fs.copyFileSync(path.join(codeRoot, file), path.join(root, file));
  for (const folder of ['.toolchain/node', '.toolchain/npm-workspace', '.toolchain/python', 'vendor/licenses', 'src', 'workers']) link(folder);
  for (const file of ['toolchain-doctor.mjs', 'toolchain-validation.mjs', 'host-launcher.mjs']) fs.copyFileSync(path.join(codeRoot, 'scripts', file), path.join(root, 'scripts', file));
  fs.copyFileSync(launcherUnderTest, path.join(root, 'scripts', 'start.ps1'));
  fs.writeFileSync(path.join(root, 'scripts', 'component-workspace-host.mjs'), FAKE_HOST);
  fs.writeFileSync(path.join(root, 'dist', 'index.html'), '<!doctype html><title>fake</title>');
  return { base, root, pidFile: path.join(base, 'host.pid') };
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// Output goes to a file: the detached host would hold a pipe open and the launcher would look hung.
function runLauncher(pkg, { port, env, extraArgs = [], timeoutMs }) {
  const outputFile = path.join(pkg.base, 'launcher-output.txt');
  const fd = fs.openSync(outputFile, 'w');
  const started = Date.now();
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(pkg.root, 'scripts', 'start.ps1'), '-NoBrowser', '-Json', '-Port', String(port), ...extraArgs], {
    env: { ...process.env, FAKE_HOST_PID_FILE: pkg.pidFile, ...env }, stdio: ['ignore', fd, fd], windowsHide: true,
  });
  fs.closeSync(fd);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error(`launcher still running after ${timeoutMs / 1000} s`)); }, timeoutMs);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, seconds: (Date.now() - started) / 1000, output: fs.readFileSync(outputFile, 'utf8') }); });
  });
}

const hostPid = (pkg) => (fs.existsSync(pkg.pidFile) ? Number(fs.readFileSync(pkg.pidFile, 'utf8')) : null);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function cleanup(pkg) {
  const pid = hostPid(pkg);
  if (pid && alive(pid)) process.kill(pid);
  fs.rmSync(pkg.base, { recursive: true, force: true });
}

await runTests({
  async 'known folder path survives a Chinese user name'() {
    // PowerShell prints in the console code page (GBK here); read as UTF-8 that gave C:\Users\����.
    const { readKnownFolder, resolveWorkspaceV2ProductRoot } = await import('../src/modules/product-workspace/open.ts');
    assert.equal(readKnownFolder("'C:\\Users\\张三\\AppData\\Local'"), 'C:\\Users\\张三\\AppData\\Local');
    assert.equal(resolveWorkspaceV2ProductRoot().toLowerCase(), path.join(process.env.LOCALAPPDATA, 'SPINE', 'workspace-v2').toLowerCase());
  },
  async 'launcher keeps waiting for a host that is still starting'() {
    const pkg = fakePackage();
    try {
      const port = await freePort();
      const delayMs = (OLD_BUDGET_SECONDS + 12) * 1000;
      const run = await runLauncher(pkg, { port, env: { FAKE_HOST_MODE: 'slow-ready', FAKE_HOST_DELAY_MS: String(delayMs) }, timeoutMs: delayMs + 120_000 });
      assert.equal(run.code, 0, run.output);
      const report = JSON.parse(run.output.trim().split(/\r?\n/u).at(-1));
      assert.equal(report.ok, true);
      assert.equal(report.processId, hostPid(pkg), 'the stand-in host is the one reported');
      assert.ok(run.seconds > OLD_BUDGET_SECONDS, `waited ${run.seconds} s`);
    } finally { cleanup(pkg); }
  },
  async 'launcher reports at once why a started host is not ready'() {
    const pkg = fakePackage();
    try {
      const port = await freePort();
      const run = await runLauncher(pkg, { port, env: { FAKE_HOST_MODE: 'not-ready' }, timeoutMs: 90_000 });
      assert.equal(run.code, 18, run.output);
      assert.match(run.output, /WORKSPACE_LOCK_BUSY/u);
      assert.ok(run.seconds < 45, `took ${run.seconds} s`);
      assert.equal(alive(hostPid(pkg)), false, 'the unhealthy host was stopped');
    } finally { cleanup(pkg); }
  },
  async 'launcher stops waiting when the host exits'() {
    const pkg = fakePackage();
    try {
      const port = await freePort();
      const run = await runLauncher(pkg, { port, env: { FAKE_HOST_MODE: 'exit', FAKE_HOST_DELAY_MS: '2000' }, timeoutMs: 90_000 });
      assert.equal(run.code, 18, run.output);
      assert.ok(run.seconds < 45, `took ${run.seconds} s`);
    } finally { cleanup(pkg); }
  },
  async 'launcher gives up at its time limit and stops the host'() {
    const pkg = fakePackage();
    try {
      const port = await freePort();
      const run = await runLauncher(pkg, { port, env: { FAKE_HOST_MODE: 'slow-ready', FAKE_HOST_DELAY_MS: '600000' }, extraArgs: ['-StartupTimeoutSeconds', '15'], timeoutMs: 90_000 });
      assert.equal(run.code, 18, run.output);
      assert.ok(run.seconds < 60, `took ${run.seconds} s`);
      assert.equal(alive(hostPid(pkg)), false, 'the host was stopped at the limit');
    } finally { cleanup(pkg); }
  },
});
