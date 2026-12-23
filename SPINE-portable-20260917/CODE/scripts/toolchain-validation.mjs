import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

export const EXACT_NODE_PACKAGES = Object.freeze({
  '@pixi-spine/all-3.8': '4.0.6',
  'pixi.js': '7.3.3',
  react: '19.2.7',
  'react-dom': '19.2.7',
  'lucide-react': '0.468.0',
  typescript: '5.9.3',
  vite: '6.4.3',
  '@vitejs/plugin-react': '4.7.0',
  playwright: '1.60.0',
  '@types/react': '19.2.16',
  '@types/react-dom': '19.2.3',
  dexie: '4.4.5',
  fflate: '0.8.3',
});

export const EXACT_WHEELS = Object.freeze({
  'psd_tools-1.18.0-cp313-cp313-win_amd64.whl': '2b01e3edd64f4eebcdefc5ae6485ac50f74a413abf6a88efd9095c84b37b68f9',
  'attrs-26.1.0-py3-none-any.whl': 'c647aa4a12dfbad9333ca4e71fe62ddc36f4e63b2d260a37a8b83d2f043ac309',
  'numpy-2.3.3-cp313-cp313-win_amd64.whl': 'f0dadeb302887f07431910f67a14d57209ed91130be0adea2f9793f1a4f817cf',
  'pillow-12.3.0-cp313-cp313-win_amd64.whl': '1cca606cd25738df4ed873d5ad46bbdb3d83b5cbca291f6b4ff13a4df6b0bbe8',
  'typing_extensions-4.16.0-py3-none-any.whl': '481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8',
});
const EXACT_PIP_WHEEL_HASH = '6d67a2b4e7f14d8b31b8b52648866fa717f45a1eb70e83002f4331d07e953717';

export class ToolchainValidationError extends Error {
  constructor(message, exitCode, code) {
    super(message);
    this.exitCode = exitCode;
    this.code = code;
  }
}

const failVersion = (message, code = 'VERSION_MISMATCH') => { throw new ToolchainValidationError(message, 10, code); };
const failIntegrity = (message, code = 'INTEGRITY_FAILURE') => { throw new ToolchainValidationError(message, 11, code); };
const sha256Bytes = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sha256File = async (filename) => sha256Bytes(await readFile(filename));
const isSha256 = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const readJson = async (filename) => JSON.parse(await readFile(filename, 'utf8'));

export function assertExactVersion(label, actual, expected) {
  if (actual !== expected) failVersion(`${label} expected ${expected}, got ${actual}`);
}

export async function assertArtifact(filename, expectedHash, label = filename) {
  let actual;
  try { actual = await sha256File(filename); }
  catch { failIntegrity(`${label} is missing`, 'MISSING_ARTIFACT'); }
  if (actual !== expectedHash) failIntegrity(`${label} hash mismatch`, 'HASH_MISMATCH');
  return actual;
}

function resolveInside(root, relativePath, label) {
  if (typeof relativePath !== 'string' || path.isAbsolute(relativePath)) failIntegrity(`${label} must be a project-relative path`);
  const absolute = path.resolve(root, ...relativePath.split('/'));
  const rel = path.relative(root, absolute);
  if (rel.startsWith('..') || path.isAbsolute(rel)) failIntegrity(`${label} escapes the project root`);
  return absolute;
}

function validateExactObjectKeys(value, required, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) failIntegrity(`${label} must be an object`);
  const actual = Object.keys(value).sort();
  const expected = [...required].sort();
  if (actual.join('\0') !== expected.join('\0')) failIntegrity(`${label} fields differ: ${actual.join(',')}`);
}

async function validateManifest(root, descriptor, schemaVersion, label) {
  if (!descriptor || typeof descriptor !== 'object') failIntegrity(`${label} descriptor is missing`);
  const manifestPath = resolveInside(root, descriptor.manifest, `${label}.manifest`);
  await assertArtifact(manifestPath, descriptor.manifestSha256, `${label} manifest`);
  const manifest = await readJson(manifestPath);
  validateExactObjectKeys(manifest, ['schemaVersion', 'entries'], `${label} manifest`);
  if (manifest.schemaVersion !== schemaVersion || !Array.isArray(manifest.entries) || manifest.entries.length === 0) {
    failIntegrity(`${label} manifest is empty or has the wrong schema`);
  }
  if (manifest.entries.length !== descriptor.fileCount) failIntegrity(`${label} manifest file count mismatch`);
  const seen = new Set();
  for (const entry of manifest.entries) {
    validateExactObjectKeys(entry, ['path', 'sha256', 'size'], `${label} entry`);
    if (seen.has(entry.path) || !Number.isSafeInteger(entry.size) || entry.size < 0 || !isSha256(entry.sha256)) failIntegrity(`${label} manifest entry is invalid`);
    seen.add(entry.path);
    const absolute = resolveInside(root, entry.path, `${label} entry path`);
    const info = await stat(absolute).catch(() => null);
    if (!info?.isFile() || info.size !== entry.size) failIntegrity(`${label} file size mismatch: ${entry.path}`);
    await assertArtifact(absolute, entry.sha256, `${label} file ${entry.path}`);
  }
  return manifest;
}

async function validateLicenseCoverage(root, licenseManifest) {
  const paths = licenseManifest.entries.map((entry) => entry.path.replaceAll('\\', '/').toLowerCase());
  const inventory = await readJson(path.join(root, 'vendor', 'licenses', 'npm', 'install-inventory.json'));
  validateExactObjectKeys(inventory, ['schemaVersion', 'platform', 'packages'], 'npm license install inventory');
  if (inventory.schemaVersion !== 'npm-license-install-inventory-1' || inventory.platform !== 'win32-x64' || !Array.isArray(inventory.packages) || inventory.packages.length === 0) failIntegrity('npm license install inventory is invalid');
  for (const key of inventory.packages) {
    const separator = key.lastIndexOf('@');
    const name = key.slice(0, separator).replace(/^@/, '').replaceAll('/', '__').toLowerCase();
    const version = key.slice(separator + 1).toLowerCase();
    const prefix = `vendor/licenses/npm/${name}@${version}/`;
    if (!paths.some((entry) => entry.startsWith(prefix) && /\/(?:spine-)?(?:license|licence|copying|notice)([-_.]|$)/i.test(entry))) {
      failIntegrity(`license archive is missing for npm package ${key}`, 'MISSING_LICENSE');
    }
  }
  for (const [name, version] of Object.entries(EXACT_NODE_PACKAGES)) {
    if (!inventory.packages.includes(`${name}@${version}`)) failIntegrity(`direct npm dependency is missing from the redistributed inventory: ${name}`, 'MISSING_LICENSE');
  }
  for (const requiredPrefix of ['vendor/licenses/runtime/node/', 'vendor/licenses/runtime/python/', ...Object.keys(EXACT_WHEELS).map((name) => `vendor/licenses/python/${name.slice(0, -4).toLowerCase()}/`)]) {
    if (!paths.some((entry) => entry.startsWith(requiredPrefix))) failIntegrity(`license archive is missing: ${requiredPrefix}`, 'MISSING_LICENSE');
  }
}

export async function validateReferenceLedger(root) {
  const ledger = await readJson(path.join(root, 'third-party-reference-ledger.json'));
  validateExactObjectKeys(ledger, ['schemaVersion', 'generatedFrom', 'entries'], 'reference ledger');
  if (ledger.schemaVersion !== 'third-party-reference-ledger-1' || !Array.isArray(ledger.entries) || ledger.entries.length < 8) failIntegrity('reference ledger schema or coverage is invalid');
  const ids = new Set();
  for (const entry of ledger.entries) {
    const metadata = ['version', 'sourceUrl', 'packageIntegrity', 'contract'];
    validateExactObjectKeys(entry, ['referenceId', 'project', 'sourcePath', 'sourceSha256', 'licensePath', 'licenseSha256', 'authorization', 'adoption', 'targetOwner', 'verification', ...metadata.filter(key => Object.hasOwn(entry, key))], `reference ${entry.referenceId ?? '?'}`);
    if (ids.has(entry.referenceId)) failIntegrity(`duplicate referenceId ${entry.referenceId}`);
    ids.add(entry.referenceId);
    // Personal local reuse may have no license file; source identity is still mandatory.
    const absentLicense = entry.licensePath === null && entry.licenseSha256 === null;
    if (!isSha256(entry.sourceSha256) || (!absentLicense && (typeof entry.licensePath !== 'string' || !isSha256(entry.licenseSha256)))) failIntegrity(`invalid source hash in ${entry.referenceId}`);
    if (entry.authorization !== 'user-authorized-internal') failIntegrity(`missing internal authorization for ${entry.referenceId}`);
    if (!['dependency', 'copied-function', 'copied-resource', 'design-only', 'rejected'].includes(entry.adoption)) failIntegrity(`invalid adoption in ${entry.referenceId}`);
    if (['dependency', 'copied-function', 'copied-resource'].includes(entry.adoption) && typeof entry.targetOwner !== 'string') failIntegrity(`adopted reference ${entry.referenceId} has no owner`);
    if (['design-only', 'rejected'].includes(entry.adoption) && entry.targetOwner !== null) failIntegrity(`non-adopted reference ${entry.referenceId} must not have an owner`);
  }
  return ledger.entries.length;
}

async function scanForbiddenRuntimeReference(root) {
  const roots = ['src', 'scripts', 'workers'].map((name) => path.join(root, name));
  const forbidden = ['c:/myprogram', 'gifcreatetools'].join('/');
  const hits = [];
  async function visit(current) {
    for (const entry of await readdir(current, { withFileTypes: true }).catch(() => [])) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) await visit(absolute);
      else if (entry.isFile() && /\.(?:[cm]?[jt]sx?|py|ps1|json|md)$/i.test(entry.name)) {
        const text = await readFile(absolute, 'utf8').catch(() => '');
        if (text.replaceAll('\\', '/').toLowerCase().includes(forbidden)) hits.push(path.relative(root, absolute));
      }
    }
  }
  for (const current of roots) await visit(current);
  if (hits.length > 0) failIntegrity(`runtime or validation reads reference path: ${hits.join(', ')}`, 'REFERENCE_PATH_DEPENDENCY');
}

export async function validateStaticToolchain(root) {
  const lock = await readJson(path.join(root, 'toolchain.lock.json'));
  validateExactObjectKeys(lock, ['schemaVersion', 'platform', 'node', 'python', 'npm', 'playwright', 'licenses', 'exitCodes'], 'toolchain lock');
  if (lock.schemaVersion !== 'toolchain-lock-1' || lock.platform !== 'win32-x64') failVersion('unsupported toolchain lock platform');
  assertExactVersion('Node lock', lock.node.version, '24.14.0');
  assertExactVersion('npm lock', lock.node.npmVersion, '11.9.0');
  assertExactVersion('Python lock', lock.python.version, '3.13.7');
  assertExactVersion('Python install strategy', lock.python.installStrategy, 'official-embeddable-zip');
  assertExactVersion('private pip bootstrap', lock.python.pipWheel?.version, '25.2');
  if (lock.python.pipWheel?.sha256 !== EXACT_PIP_WHEEL_HASH) failIntegrity('private pip bootstrap wheel hash differs from the frozen value');
  assertExactVersion('Playwright lock', lock.playwright.version, '1.60.0');
  if (lock.exitCodes?.environmentOrVersion !== 10 || lock.exitCodes?.integrityOrDependency !== 11) failIntegrity('toolchain exit code contract changed');
  // The reinstall kit (installers, wheels, npm cache, Playwright) is no longer shipped (2026-12-01 clean-up):
  // the lock still pins it, and the installed toolchain below is checked against those pins.

  const wheelByFile = new Map(lock.python.wheels.map((entry) => [path.posix.basename(entry.path), entry]));
  for (const [filename, expectedHash] of Object.entries(EXACT_WHEELS)) {
    const wheel = wheelByFile.get(filename);
    if (!wheel || wheel.sha256 !== expectedHash) failIntegrity(`wheel lock mismatch for ${filename}`);
  }
  if (wheelByFile.size !== Object.keys(EXACT_WHEELS).length) failIntegrity('unexpected wheel dependency in toolchain lock');

  const packageJson = await readJson(path.join(root, 'package.json'));
  const direct = { ...(packageJson.dependencies ?? {}), ...(packageJson.devDependencies ?? {}) };
  if (Object.keys(direct).length !== Object.keys(EXACT_NODE_PACKAGES).length) failIntegrity('direct npm dependency count changed');
  for (const [name, version] of Object.entries(EXACT_NODE_PACKAGES)) assertExactVersion(`package.json ${name}`, direct[name], version);
  const packageLockPath = resolveInside(root, lock.npm.packageLock, 'npm package lock');
  await assertArtifact(packageLockPath, lock.npm.packageLockSha256, 'package-lock.json');
  const packageLock = await readJson(packageLockPath);
  const lockDirect = { ...(packageLock.packages?.['']?.dependencies ?? {}), ...(packageLock.packages?.['']?.devDependencies ?? {}) };
  for (const [name, version] of Object.entries(EXACT_NODE_PACKAGES)) {
    assertExactVersion(`package-lock root ${name}`, lockDirect[name], version);
    const installed = packageLock.packages?.[`node_modules/${name}`];
    assertExactVersion(`package-lock package ${name}`, installed?.version, version);
    if (typeof installed?.integrity !== 'string' || !installed.integrity.startsWith('sha512-')) failIntegrity(`${name} has no registry integrity`);
  }
  if (!Array.isArray(lock.npm.lifecycleScriptAllowlist) || lock.npm.lifecycleScriptAllowlist.length !== 0) failIntegrity('npm lifecycle allowlist must stay empty');

  const requirements = await readFile(path.join(root, 'workers', 'psd-indexer', 'requirements.lock'), 'utf8');
  for (const expectedHash of Object.values(EXACT_WHEELS)) if (!requirements.includes(`--hash=sha256:${expectedHash}`)) failIntegrity(`requirements.lock is missing wheel hash ${expectedHash}`);
  for (const forbidden of ['aggdraw', 'scipy', 'scikit-image']) if (new RegExp(`^${forbidden}==`, 'mi').test(requirements)) failIntegrity(`forbidden Python dependency ${forbidden}`);

  const licenseManifest = await validateManifest(root, lock.licenses, 'license-vendor-manifest-1', 'license');
  await validateLicenseCoverage(root, licenseManifest);
  const referenceEntries = await validateReferenceLedger(root);
  await scanForbiddenRuntimeReference(root);
  return { lock, packageLock, evidence: { directNodePackages: Object.keys(EXACT_NODE_PACKAGES).length, wheels: wheelByFile.size, licenseFiles: licenseManifest.entries.length, referenceEntries } };
}

export async function validateInstalledToolchain(root) {
  const result = await validateStaticToolchain(root);
  const lock = result.lock;
  const nodeExecutable = resolveInside(root, lock.node.executable, 'Node executable');
  const npmCli = resolveInside(root, lock.node.npmCli, 'npm CLI');
  const pythonExecutable = resolveInside(root, lock.python.executable, 'Python executable');
  const npmInstallRoot = resolveInside(root, lock.npm.installRoot, 'npm install root');
  const probe = (label, file, args) => {
    try { return execFileSync(file, args, { encoding: 'utf8', windowsHide: true }).trim(); }
    catch (error) { failIntegrity(`${label} cannot run: ${error.code ?? error.message}`, 'MISSING_RUNTIME'); }
  };
  const nodeVersion = probe('private Node', nodeExecutable, ['--version']).replace(/^v/, '');
  const npmVersion = probe('private npm', nodeExecutable, [npmCli, '--version']);
  const pythonVersion = probe('private Python', pythonExecutable, ['--version']).replace(/^Python\s+/, '');
  assertExactVersion('private Node', nodeVersion, lock.node.version);
  assertExactVersion('private npm', npmVersion, lock.node.npmVersion);
  assertExactVersion('private Python', pythonVersion, lock.python.version);
  let npmPackages;
  try {
    npmPackages = JSON.parse(execFileSync(nodeExecutable, [npmCli, 'ls', '--depth=0', '--json', '--prefix', npmInstallRoot], { encoding: 'utf8', windowsHide: true, env: { ...process.env, npm_config_update_notifier: 'false' } }));
  } catch (error) {
    failIntegrity(`private npm dependency probe failed: ${error.stderr?.toString().trim() || error.message}`, 'NPM_INSTALL_PROBE_FAILED');
  }
  for (const [name, version] of Object.entries(EXACT_NODE_PACKAGES)) {
    assertExactVersion(`private npm package ${name}`, npmPackages.dependencies?.[name]?.version, version);
  }
  const importProbe = [
    'import importlib.metadata as m, json',
    "expected={'psd-tools':'1.18.0','attrs':'26.1.0','numpy':'2.3.3','Pillow':'12.3.0','typing-extensions':'4.16.0'}",
    'actual={k:m.version(k) for k in expected}',
    "assert actual == expected, f'{actual!r}'",
    'print(json.dumps(actual, sort_keys=True))',
  ].join(';');
  let pythonPackages;
  try { pythonPackages = JSON.parse(execFileSync(pythonExecutable, ['-c', importProbe], { encoding: 'utf8', windowsHide: true }).trim()); }
  catch (error) { failIntegrity(`private Python import probe failed: ${error.stderr?.toString().trim() || error.message}`, 'PYTHON_IMPORT_FAILED'); }
  return {
    schemaVersion: 'toolchain-doctor-report-1',
    ok: true,
    platform: `${process.platform}-${process.arch}`,
    paths: { node: nodeExecutable, npmCli, npmInstallRoot, python: pythonExecutable },
    versions: { node: nodeVersion, npm: npmVersion, python: pythonVersion, pythonPackages },
    hashes: { packageLock: lock.npm.packageLockSha256, licenseManifest: lock.licenses.manifestSha256 },
    evidence: result.evidence,
  };
}

export function validateLicenseFixture(paths, requiredPrefix) {
  if (!paths.some((entry) => entry.startsWith(requiredPrefix))) failIntegrity(`license fixture is missing ${requiredPrefix}`, 'MISSING_LICENSE');
}
