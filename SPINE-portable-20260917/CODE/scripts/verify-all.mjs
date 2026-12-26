#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const codeRoot = path.resolve(scriptsDir, '..');

const SLOW_OR_ISOLATED_SCRIPTS = new Set([
  'build-frontend-preserve-smoke.mjs',
  'startup-check-smoke.mjs',
  'startup-wait-smoke.mjs',
]);

const FAST_SUBSET = [
  'security-boundary-smoke.mjs',
  'provider-image-models-smoke.mjs',
  'provider-model-list-smoke.mjs',
  'provider-endpoint-allowlist-smoke.mjs',
  'reskin-runtime-parity-smoke.mjs',
  'reskin-viewport-visibility-smoke.mjs',
  'reskin-dna-plan-smoke.mjs',
  'reskin-multi-entity-smoke.mjs',
  'reskin-phantom-fx-smoke.mjs',
  'reskin-differential-qa-smoke.mjs',
  'reskin-v23-ui-e2e-smoke.mjs',
  'reskin-weapon-smoke.mjs',
  'reskin-runner-closed-loop-smoke.mjs',
  'reskin-prompt-preview-smoke.mjs',
  'reskin-parallel-smoke.mjs',
  'reskin-host-smoke.mjs',
  'reskin-pipeline-smoke.mjs',
  'reskin-qa-gate-smoke.mjs',
  'template-library-smoke.mjs',
];

function checkRunnerDag() {
  const runnerDir = path.join(codeRoot, 'src', 'modules', 'reskin', 'runner');
  const files = fs.readdirSync(runnerDir).filter((name) => name.endsWith('.ts')).sort();
  const fileSet = new Set(files.map((name) => name.replace(/\.ts$/u, '')));
  const graph = new Map();
  for (const file of files) {
    const mod = file.replace(/\.ts$/u, '');
    const src = fs.readFileSync(path.join(runnerDir, file), 'utf8');
    const deps = new Set();
    for (const match of src.matchAll(/from\s+['"]\.\/([A-Za-z0-9_-]+)(?:\.ts)?['"]/gu)) {
      if (fileSet.has(match[1])) deps.add(match[1]);
    }
    graph.set(mod, [...deps]);
  }

  const visiting = new Set();
  const visited = new Set();
  const cycles = [];
  function dfs(node, trail) {
    if (visited.has(node)) return;
    if (visiting.has(node)) {
      const start = trail.indexOf(node);
      cycles.push([...trail.slice(start), node].join(' -> '));
      return;
    }
    visiting.add(node);
    for (const dep of graph.get(node) ?? []) {
      dfs(dep, [...trail, node]);
    }
    visiting.delete(node);
    visited.add(node);
  }
  for (const mod of graph.keys()) dfs(mod, []);
  if (cycles.length) {
    throw new Error(`Reskin runner DAG cycle detected:\n${cycles.join('\n')}`);
  }
  return { moduleCount: files.length, cycles: 0 };
}

const args = new Set(process.argv.slice(2));
const fastMode = args.has('--fast');
const includeSlow = args.has('--include-slow');

const startedAll = Date.now();
let failedCount = 0;

try {
  const dag = checkRunnerDag();
  process.stdout.write(`[PASS] runner-dag (${dag.moduleCount} modules, 0 cycles)\n`);
} catch (error) {
  failedCount += 1;
  process.stderr.write(`[FAIL] runner-dag: ${error instanceof Error ? error.message : String(error)}\n`);
}

const discovered = fs.readdirSync(scriptsDir)
  .filter((name) => name.endsWith('-smoke.mjs'))
  .sort((a, b) => a.localeCompare(b, 'en'));

let selected;
if (fastMode) {
  const discoveredSet = new Set(discovered);
  selected = FAST_SUBSET.filter((name) => discoveredSet.has(name));
} else if (includeSlow) {
  selected = discovered;
} else {
  selected = discovered.filter((name) => !SLOW_OR_ISOLATED_SCRIPTS.has(name));
}

const results = [];
for (const scriptName of selected) {
  const started = Date.now();
  const run = spawnSync(process.execPath, [path.join(scriptsDir, scriptName)], {
    cwd: codeRoot,
    encoding: 'utf8',
    windowsHide: true,
  });
  const elapsedMs = Date.now() - started;
  const ok = run.status === 0;
  results.push({ scriptName, ok, elapsedMs });
  if (ok) {
    process.stdout.write(`[PASS] ${scriptName} (${elapsedMs}ms)\n`);
  } else {
    failedCount += 1;
    process.stderr.write(`[FAIL] ${scriptName} (exit=${run.status ?? 'signal'}, ${elapsedMs}ms)\n`);
    if (run.stdout?.trim()) process.stderr.write(`${run.stdout.trim()}\n`);
    if (run.stderr?.trim()) process.stderr.write(`${run.stderr.trim()}\n`);
  }
}

const totalMs = Date.now() - startedAll;
const passedScripts = results.filter((item) => item.ok).length;
process.stdout.write(
  `\nSummary: ${passedScripts}/${results.length} smoke scripts passed${failedCount ? `, ${failedCount} check(s) failed` : ''} in ${(totalMs / 1000).toFixed(2)}s.\n`,
);

if (failedCount > 0) process.exit(1);
