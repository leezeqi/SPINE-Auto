import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './contract.mjs';

// Only shipped code and build inputs; never the workspace, credentials, outputs or reports.
// src includes all transitive owners. (2026-12-01: the build-time background-asset copy and the
// old design documents were removed from the package, so they are no longer source roots.)
const SOURCE_ROOTS = Object.freeze([
  'CODE/package.json', 'CODE/package-lock.json', 'CODE/toolchain.lock.json',
  'CODE/tsconfig.json', 'CODE/tsconfig.toolchain.json', 'CODE/index.html', 'CODE/src', 'CODE/scripts', 'CODE/workers',
  'CODE/config/role-production-runtime', 'CODE/config/component-structure-reviews',
  'CODE/local-inference/runner.py', 'CODE/local-inference/adapters.py', 'CODE/local-inference/extract_archive.py',
  'CODE/local-inference/requirements.lock', 'CODE/local-inference/model-manifest.json',
]);
const BUILD_RECEIPT = 'product-build-receipt.json';

export function buildCurrentProductSourceSnapshot(projectRoot = path.dirname(REPO_ROOT)) {
  const files = collectFiles(projectRoot, SOURCE_ROOTS).map((relativePath) => ({
    path: relativePath,
    sha256: digest(fs.readFileSync(path.join(projectRoot, ...relativePath.split('/')))),
  }));
  return snapshot('role-production-source-snapshot-2', files);
}

export function writeProductBuildReceipt(sourceSnapshot, projectRoot = path.dirname(REPO_ROOT)) {
  const current = buildCurrentProductSourceSnapshot(projectRoot);
  if (sourceSnapshot.treeSha256 !== current.treeSha256) fail('PRODUCT_E2E_SOURCE_CHANGED_DURING_BUILD');
  const result = snapshot('role-production-build-snapshot-2', buildFiles(projectRoot), { sourceTreeSha256: current.treeSha256 });
  fs.writeFileSync(path.join(projectRoot, 'CODE', 'dist', BUILD_RECEIPT), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

export function buildCurrentProductBuildSnapshot(projectRoot = path.dirname(REPO_ROOT)) {
  const receiptPath = path.join(projectRoot, 'CODE', 'dist', BUILD_RECEIPT);
  if (!fs.existsSync(receiptPath)) fail('PRODUCT_E2E_BUILD_RECEIPT_MISSING');
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  validateSnapshot(receipt, 'role-production-build-snapshot-2', 'PRODUCT_E2E_BUILD_SNAPSHOT_INVALID');
  const actual = snapshot('role-production-build-snapshot-2', buildFiles(projectRoot), { sourceTreeSha256: receipt.sourceTreeSha256 });
  if (actual.treeSha256 !== receipt.treeSha256) fail('PRODUCT_E2E_BUILD_RECEIPT_STALE');
  return actual;
}

export function validateCurrentProductSnapshots(sourceSnapshot, buildSnapshot, projectRoot = path.dirname(REPO_ROOT)) {
  validateSnapshot(sourceSnapshot, 'role-production-source-snapshot-2', 'PRODUCT_E2E_SOURCE_SNAPSHOT_INVALID');
  validateSnapshot(buildSnapshot, 'role-production-build-snapshot-2', 'PRODUCT_E2E_BUILD_SNAPSHOT_INVALID');
  const currentSource = buildCurrentProductSourceSnapshot(projectRoot);
  if (sourceSnapshot.treeSha256 !== currentSource.treeSha256) fail('PRODUCT_E2E_SOURCE_STALE');
  if (buildSnapshot.sourceTreeSha256 !== currentSource.treeSha256) fail('PRODUCT_E2E_BUILD_SOURCE_MISMATCH');
  const currentBuild = buildCurrentProductBuildSnapshot(projectRoot);
  if (buildSnapshot.treeSha256 !== currentBuild.treeSha256) fail('PRODUCT_E2E_BUILD_STALE');
}

function buildFiles(projectRoot) {
  const distRoot = path.join(projectRoot, 'CODE', 'dist');
  if (!fs.existsSync(path.join(distRoot, 'index.html'))) fail('PRODUCT_E2E_BUILD_MISSING');
  return walkFiles(distRoot).filter((file) => file !== path.join(distRoot, BUILD_RECEIPT)).map((file) => ({
    path: path.relative(projectRoot, file).replaceAll(path.sep, '/'),
    sha256: digest(fs.readFileSync(file)),
  }));
}

function collectFiles(root, entries) {
  const files = [];
  for (const entry of entries) {
    const target = path.join(root, ...entry.split('/'));
    if (!fs.existsSync(target)) fail('PRODUCT_E2E_SOURCE_PATH_MISSING', entry);
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) fail('PRODUCT_E2E_SOURCE_PATH_INVALID', entry);
    if (stat.isFile()) files.push(target);
    else if (stat.isDirectory()) files.push(...walkFiles(target));
    else fail('PRODUCT_E2E_SOURCE_PATH_INVALID', entry);
  }
  return [...new Set(files.map((file) => path.relative(root, file).replaceAll(path.sep, '/')))]
    .sort((left, right) => left.localeCompare(right, 'en'));
}

function walkFiles(root) {
  const files = [];
  const visit = (directory) => {
    for (const name of fs.readdirSync(directory).sort((left, right) => left.localeCompare(right, 'en'))) {
      if (name === '__pycache__' || /\.py[co]$/u.test(name)) continue;
      if (/^(?:\.env(?:\..*)?|credentials(?:\..*)?|vault(?:\..*)?)$/iu.test(name) || /\.(?:pem|key)$/iu.test(name)) fail('PRODUCT_E2E_SENSITIVE_SOURCE_PATH');
      const target = path.join(directory, name);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) fail('PRODUCT_E2E_SOURCE_PATH_INVALID');
      if (stat.isDirectory()) visit(target);
      else if (stat.isFile()) files.push(target);
    }
  };
  visit(root);
  return files;
}

function snapshot(schemaVersion, files, extra = {}) {
  if (files.length === 0) fail('PRODUCT_E2E_SOURCE_SNAPSHOT_INVALID', 'empty');
  const core = { schemaVersion, ...extra, files };
  return { ...core, treeSha256: digest(Buffer.from(canonicalJson(core), 'utf8')) };
}

function validateSnapshot(value, schemaVersion, errorCode) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(errorCode);
  const build = schemaVersion === 'role-production-build-snapshot-2';
  const keys = ['schemaVersion', 'files', 'treeSha256', ...(build ? ['sourceTreeSha256'] : [])].sort();
  if (Object.keys(value).sort().join() !== keys.join() || value.schemaVersion !== schemaVersion || !Array.isArray(value.files) || value.files.length === 0 || !isHash(value.treeSha256) || (build && !isHash(value.sourceTreeSha256))) fail(errorCode);
  const seen = new Set();
  for (const entry of value.files) {
    if (!entry || Object.keys(entry).sort().join() !== 'path,sha256' || typeof entry.path !== 'string' || !entry.path || entry.path.includes('..') || path.isAbsolute(entry.path) || !isHash(entry.sha256) || seen.has(entry.path)) fail(errorCode);
    seen.add(entry.path);
  }
  const { treeSha256, ...core } = value;
  if (treeSha256 !== digest(Buffer.from(canonicalJson(core), 'utf8'))) fail(errorCode, 'tree hash');
}

function isHash(value) { return typeof value === 'string' && /^sha256-[0-9a-f]{64}$/u.test(value); }
function digest(bytes) { return `sha256-${createHash('sha256').update(bytes).digest('hex')}`; }
function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}
function fail(code, detail = '') { const error = new Error(`${code}:${detail}`); error.code = code; throw error; }
